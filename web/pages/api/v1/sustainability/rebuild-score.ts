// rebuild-score.ts

import { NextApiRequest, NextApiResponse } from "next";
import { withCronJobAudit } from "lib/cron/withCronJobAudit";
import { withNhlOffSeasonSkip } from "lib/cron/nhlOffSeason";
import { normalizeDependencyError } from "lib/cron/normalizeDependencyError";
import { sanitizeCronDiagnostic } from "lib/cron/statsUpdateSafety";
import { CronTimedResponse, withCronJobTiming } from "lib/cron/timingContract";
import adminOnly, { invokedByCron } from "utils/adminOnlyMiddleware";
import { loadPlayersForSnapshot } from "lib/sustainability/windows";
import {
  fetchSkillLeagueRef,
  buildScoreForPlayerWindow,
  upsertScores
} from "lib/sustainability/score";
import { PosGroup } from "lib/sustainability/priors";
import { resolveSeasonId } from "lib/sustainability/resolveSeasonId";
import {
  assertScorePrerequisites,
  isSustainabilityDependencyError,
} from "lib/sustainability/dependencyChecks";
import { countExtremeSustainabilityRows } from "lib/sustainability/observability";
import {
  compareSustainabilityDistributionDrift,
  compareSustainabilityScoreSample
} from "lib/sustainability/observability";
import supabase from "lib/supabase/server";
import { fetchAllSupabasePages } from "lib/supabase/pagination";
import { detectSustainabilitySourceAdvance } from "lib/sustainability/incremental";
import {
  assignSustainabilityQuintiles,
  buildSustainabilityDistributionSnapshot,
  persistSustainabilityDistributionSnapshots,
  toSustainabilityDistributionSnapshotRows
} from "lib/sustainability/distribution";
import { loadActiveSustainabilityConfig } from "lib/sustainability/config";
import { runNaturalScoreCyclePage } from "lib/sustainability/naturalScoreCycle";

export async function rebuildScoreHandler(
  req: NextApiRequest,
  res: NextApiResponse<CronTimedResponse<Record<string, unknown>>>,
) {
  const t0 = Date.now();
  const withTiming = (body: Record<string, unknown>, endedAt = Date.now()) =>
    withCronJobTiming(body, t0, endedAt);
  const phaseTimingsMs: Record<string, number> = {};
  let phaseStarted = t0;
  // Failure receipts name the last phase that finished and whether score
  // writes began, so a 500 shows where it stopped and if rows may be partial.
  let lastCompletedPhase: string | null = null;
  let scoreWritesStarted: boolean | null = false;
  // Per-read timings from the score prerequisites; a failed read also names itself.
  let prerequisiteTimingsMs: Record<string, number> | null = null;
  const finishPhase = (phase: string) => {
    const ended = Date.now();
    phaseTimingsMs[phase] = ended - phaseStarted;
    phaseStarted = ended;
    lastCompletedPhase = phase;
  };
  const prerequisiteReads = ["player_baselines", "sustainability_priors", "sustainability_window_z"];
  const failureReceipt = (errorSource: "thrown" | "structured_dependency", e?: any) => ({
    error_source: errorSource,
    last_completed_phase: lastCompletedPhase,
    score_writes_started: scoreWritesStarted,
    phase_timings_ms: phaseTimingsMs,
    prerequisite_read: prerequisiteReads.includes(e?.prerequisite_read) ? e.prerequisite_read : null,
    prerequisite_timings_ms: e?.prerequisite_timings_ms ?? prerequisiteTimingsMs,
  });
  // Short, scrubbed identifiers only: a PostgREST error can arrive with an
  // empty message and only its code to say what failed.
  const errorIdentity = (e: any) => {
    const shortText = (value: unknown, max: number) =>
      (typeof value === "string" && value.trim()) || typeof value === "number"
        ? sanitizeCronDiagnostic(String(value)).slice(0, max)
        : null;
    return {
      error_name: shortText(e?.name, 80),
      error_code: shortText(e?.code, 40),
      error_message_empty: !(typeof e?.message === "string" && e.message.trim()),
    };
  };
  try {
    const season = await resolveSeasonId(req.query.season);
    lastCompletedPhase = "resolve_season";
    const snapshot = String(
      req.query.snapshot_date || new Date().toISOString().slice(0, 10),
    );
    const force =
      req.query.force === "1" || req.query.force === "true";
    const dry = req.query.dry === "1" || req.query.dry === "true";
    const limit = Number(req.query.limit || 250);
    const offset = Number(req.query.offset || 0);
    const runAll =
      req.query.runAll === "1" ||
      req.query.runAll === "true" ||
      req.query.run_all === "1" ||
      req.query.run_all === "true";

    if (snapshot === process.env.SUSTAINABILITY_QUALIFICATION_DATE) {
      const release = process.env.VERCEL_GIT_COMMIT_SHA;
      const cronQuery = Object.keys(req.query).every(key => ["season", "limit", "offset"].includes(key));
      if (process.env.VERCEL_ENV !== "production" || !release || !/^[0-9a-f]{40}$/.test(release)
          || !cronQuery || req.method !== "GET" || req.headers?.["user-agent"] !== "vercel-cron/1.0"
          || !invokedByCron(req.headers?.authorization ?? "") || req.query.season !== "current"
          || req.query.limit !== "250" || req.query.offset !== String(offset) || ![0, 250, 500, 750].includes(offset)) {
        return res.status(409).json(withTiming({ success: false, message: "Qualification requires its scheduled score page" }));
      }
      const receipt = await runNaturalScoreCyclePage({
        client: supabase, snapshot, season, offset, release,
        onWriteAttempt: () => { scoreWritesStarted = null; },
        onPageRecorded: (written) => {
          scoreWritesStarted = written > 0;
          finishPhase("qualification_page_recorded");
        },
      });
      finishPhase("qualification_complete");
      return res.status(receipt.success ? 200 : 409).json(withTiming({ ...receipt, phase_timings_ms: phaseTimingsMs }));
    }

    const { ids, posMap } = await loadPlayersForSnapshot(snapshot);
    finishPhase("load_players");
    const batchOffsets = runAll
      ? Array.from(
          { length: Math.ceil(ids.length / limit) },
          (_, index) => index * limit,
        )
      : [offset];

    const windows = [
      { code: "l3", n: 3 },
      { code: "l5", n: 5 },
      { code: "l10", n: 10 },
      { code: "l20", n: 20 },
    ] as const;

    // Skip only when this snapshot's requested batch is already current.
    const sourceAdvance = force
      ? null
      : await detectSustainabilitySourceAdvance(supabase, {
          snapshotDate: snapshot,
          playerIds: batchOffsets.flatMap((batchOffset) =>
            ids.slice(batchOffset, batchOffset + limit),
          ),
          windowCodes: windows.map((window) => window.code),
        });
    finishPhase("incremental_source");
    if (sourceAdvance && !sourceAdvance.shouldProcess) {
      return res.status(200).json(
        withTiming({
          success: true,
          skipped: true,
          reason: sourceAdvance.reason,
          snapshot_date: snapshot,
          source_advance: sourceAdvance,
          phase_timings_ms: phaseTimingsMs,
        }),
      );
    }
    prerequisiteTimingsMs = { ...(await assertScorePrerequisites(season, snapshot)) };
    finishPhase("prerequisites");
    const activeConfig = await loadActiveSustainabilityConfig(supabase);
    finishPhase("active_config");

    // cache league skill refs by pos group
    const refs: Record<PosGroup, any> = {
      F: await fetchSkillLeagueRef(season, "F"),
      D: await fetchSkillLeagueRef(season, "D"),
    } as any;
    finishPhase("league_references");

    let rows: any[] = [];
    let totalPlayers = 0;
    let skippedInsufficientInputs = 0;

    for (const batchOffset of batchOffsets) {
      const batch = ids.slice(batchOffset, batchOffset + limit);
      totalPlayers += batch.length;

      for (const pid of batch) {
        const pg = posMap.get(pid as number) as PosGroup | undefined;
        if (!pg) continue;
        for (const w of windows) {
          const { row } = await buildScoreForPlayerWindow(
            season,
            pid,
            snapshot,
            pg,
            w,
            refs[pg],
            activeConfig.weights,
            {
              modelVersion: activeConfig.modelVersion,
              configHash: activeConfig.configHash
            }
          );
          if (row) rows.push(row);
          else skippedInsufficientInputs += 1;
        }
      }
    }
    finishPhase("build_scores");
    const distributionSnapshot = runAll
      ? Object.fromEntries(
          windows.map((window) => [
            window.code,
            buildSustainabilityDistributionSnapshot(
              rows
                .filter((row) => row.window_code === window.code)
                .map((row) => row.s_100)
            )
          ])
        )
      : null;
    if (distributionSnapshot) {
      rows = assignSustainabilityQuintiles(rows, distributionSnapshot);
    }
    const distributionRows = distributionSnapshot
      ? toSustainabilityDistributionSnapshotRows({
          configRevision: activeConfig.configRevision,
          modelVersion: activeConfig.modelVersion,
          configHash: activeConfig.configHash,
          seasonId: season,
          snapshotDate: snapshot,
          snapshots: distributionSnapshot
        })
      : [];
    finishPhase("distribution_snapshot");

    const sampleSize = Math.max(0, Math.min(25, Number(req.query.verify_sample ?? 10)));
    const sampledRows = [...rows]
      .sort(() => Math.random() - 0.5)
      .slice(0, sampleSize);
    const sampledPlayerIds = Array.from(
      new Set(sampledRows.map((row) => row.player_id))
    );
    const storedResult = sampledPlayerIds.length
      ? await supabase
          .from("sustainability_scores")
          .select("player_id, snapshot_date, window_code, s_raw, s_100")
          .eq("snapshot_date", snapshot)
          .in("player_id", sampledPlayerIds)
      : { data: [], error: null };
    if (storedResult.error) throw storedResult.error;
    const recomputeVerification = compareSustainabilityScoreSample(
      sampledRows,
      storedResult.data ?? []
    );
    finishPhase("verify_sample");

    scoreWritesStarted = !dry && rows.length > 0;
    const { inserted, chunks } = await upsertScores(rows, dry);
    finishPhase("persist_scores");
    const persistedDistributionSnapshots =
      await persistSustainabilityDistributionSnapshots({
        client: supabase,
        rows: distributionRows,
        dry
      });
    finishPhase("persist_distribution_snapshot");
    const anomalyCount = countExtremeSustainabilityRows(rows);
    let distributionDrift: Record<string, unknown> | null = null;
    if (runAll && !dry) {
      const start = new Date(`${snapshot}T00:00:00.000Z`);
      start.setUTCDate(start.getUTCDate() - 7);
      const historyRows = await fetchAllSupabasePages<{
        snapshot_date: string;
        s_100: number;
      }>(({ from, to }) =>
        supabase
          .from("sustainability_scores")
          .select("snapshot_date, s_100")
          .gte("snapshot_date", start.toISOString().slice(0, 10))
          .lte("snapshot_date", snapshot)
          .eq("window_code", "l10")
          .order("snapshot_date", { ascending: true })
          .order("player_id", { ascending: true })
          .range(from, to)
      );
      const byDate = new Map<string, number[]>();
      for (const row of historyRows) {
        const values = byDate.get(row.snapshot_date) ?? [];
        values.push(row.s_100);
        byDate.set(row.snapshot_date, values);
      }
      distributionDrift = compareSustainabilityDistributionDrift(
        byDate.get(snapshot) ?? [],
        [...byDate.entries()]
          .filter(([date]) => date !== snapshot)
          .map(([, values]) => values)
      );
      finishPhase("distribution_drift");
    }
    if (recomputeVerification.alert || distributionDrift?.status === "alert") {
      console.warn("sustainability_observability_alert", {
        snapshot_date: snapshot,
        recompute_verification: recomputeVerification,
        distribution_drift: distributionDrift,
      });
    }
    const duration_s = ((Date.now() - t0) / 1000).toFixed(2);
    console.info("sustainability_rebuild_score", {
      season,
      snapshot_date: snapshot,
      dry,
      processed_players: totalPlayers,
      rows_built: rows.length,
      rows_skipped_insufficient_inputs: skippedInsufficientInputs,
      rows_upserted: inserted,
      anomaly_count: anomalyCount,
      recompute_verification: recomputeVerification,
      distribution_drift: distributionDrift,
      distribution_snapshot: distributionSnapshot,
      distribution_snapshots_persisted: persistedDistributionSnapshots,
      phase_timings_ms: phaseTimingsMs,
      prerequisite_timings_ms: prerequisiteTimingsMs,
    });
    return res.status(200).json(
      withTiming({
        success: true,
        season,
        snapshot_date: snapshot,
        dry,
        force,
        source_advance: sourceAdvance,
        config_revision: activeConfig.configRevision,
        model_version: activeConfig.modelVersion,
        config_hash: activeConfig.configHash,
        run_all: runAll,
        processed_players: totalPlayers,
        rows_built: rows.length,
        rows_skipped_insufficient_inputs: skippedInsufficientInputs,
        rows_upserted: inserted,
        write_chunks: chunks,
        anomaly_count: anomalyCount,
        recompute_verification: recomputeVerification,
        distribution_drift: distributionDrift,
        distribution_snapshot: distributionSnapshot,
        distribution_snapshots_persisted: persistedDistributionSnapshots,
        phase_timings_ms: phaseTimingsMs,
        prerequisite_timings_ms: prerequisiteTimingsMs,
        batches_processed: batchOffsets.length,
        sample: rows.slice(0, 5),
        duration_s,
      }),
    );
  } catch (e: any) {
    if (isSustainabilityDependencyError(e)) {
      return res.status(e.statusCode).json(
        withTiming({
          success: false,
          message: e.issue.message,
          prerequisite: e.issue,
          dependencyError: {
            kind: "dependency_error",
            source: "unknown",
            classification: "structured_upstream_error",
            message: e.issue.message,
            detail: e.issue.detail,
            htmlLike: false,
          },
          ...failureReceipt("structured_dependency", e),
        }),
      );
    }
    const dependencyError = normalizeDependencyError(e);
    const receipt = { ...failureReceipt("thrown", e), ...errorIdentity(e) };
    console.error("rebuild-score error", {
      message: dependencyError.message,
      classification: dependencyError.classification,
      error_name: receipt.error_name,
      error_code: receipt.error_code,
      error_message_empty: receipt.error_message_empty,
      last_completed_phase: receipt.last_completed_phase,
      score_writes_started: receipt.score_writes_started,
      prerequisite_read: receipt.prerequisite_read,
    });
    return res.status(500).json(
      withTiming({
        success: false,
        message: dependencyError.message,
        dependencyError,
        ...receipt,
      }),
    );
  }
}

export default adminOnly(withCronJobAudit(withNhlOffSeasonSkip(rebuildScoreHandler as any)));
