import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("utils/adminOnlyMiddleware", () => ({
  default: (handler: any) => handler,
  invokedByCron: (header: string) => header === "Bearer fixture-cron",
}));

const { runQualification } = vi.hoisted(() => ({ runQualification: vi.fn() }));
vi.mock("lib/sustainability/naturalScoreCycle", () => ({ runNaturalScoreCyclePage: runQualification }));

vi.mock("lib/cron/withCronJobAudit", () => ({
  withCronJobAudit: (handler: any) => handler
}));

vi.mock("lib/cron/nhlOffSeason", () => ({
  withNhlOffSeasonSkip: (handler: any) => handler
}));

const {
  assertScorePrerequisitesMock,
  detectSourceAdvanceMock,
  loadPlayersForSnapshotMock,
  resolveSeasonIdMock,
  buildScoreMock,
  loadConfigMock,
  upsertScoresMock,
  supabaseFromMock,
  scoreUpsertMock,
  distributionUpsertMock,
  issue
} = vi.hoisted(() => ({
  assertScorePrerequisitesMock: vi.fn(),
  detectSourceAdvanceMock: vi.fn(),
  loadPlayersForSnapshotMock: vi.fn(),
  resolveSeasonIdMock: vi.fn(),
  buildScoreMock: vi.fn(),
  loadConfigMock: vi.fn(),
  upsertScoresMock: vi.fn(),
  supabaseFromMock: vi.fn(),
  scoreUpsertMock: vi.fn(),
  distributionUpsertMock: vi.fn(),
  issue: {
    code: "missing_sustainability_window_z",
    message:
      "Missing sustainability_window_z rows required for sustainability score rebuild.",
    detail:
      "No sustainability_window_z rows were found for season 20252026 and snapshot 2026-03-21.",
    action:
      "Run /api/v1/sustainability/rebuild-window-z for the requested season and snapshot before rebuilding scores."
  } as const
}));

vi.mock("../../../../../lib/sustainability/incremental", () => ({
  detectSustainabilitySourceAdvance: detectSourceAdvanceMock
}));

vi.mock("../../../../../lib/sustainability/dependencyChecks", async () => {
  const actual =
    await vi.importActual<
      typeof import("../../../../../lib/sustainability/dependencyChecks")
    >("../../../../../lib/sustainability/dependencyChecks");
  return {
    ...actual,
    assertScorePrerequisites: assertScorePrerequisitesMock
  };
});

vi.mock("../../../../../lib/sustainability/windows", () => ({
  loadPlayersForSnapshot: loadPlayersForSnapshotMock
}));

vi.mock("../../../../../lib/sustainability/resolveSeasonId", () => ({
  resolveSeasonId: resolveSeasonIdMock
}));

vi.mock("lib/supabase/server", () => ({
  default: { from: supabaseFromMock }
}));

vi.mock("lib/sustainability/score", async () => {
  const actual = await vi.importActual<typeof import("lib/sustainability/score")>("lib/sustainability/score");
  upsertScoresMock.mockImplementation(actual.upsertScores);
  return {
    ...actual,
    fetchSkillLeagueRef: vi.fn().mockResolvedValue({}),
    buildScoreForPlayerWindow: buildScoreMock,
    upsertScores: upsertScoresMock
  };
});

vi.mock("lib/sustainability/config", () => ({
  loadActiveSustainabilityConfig: loadConfigMock
}));

import handler from "../../../../../pages/api/v1/sustainability/rebuild-score";
import { rebuildScoreHandler } from "../../../../../pages/api/v1/sustainability/rebuild-score";
import { SustainabilityDependencyError } from "../../../../../lib/sustainability/dependencyChecks";

function createMockRes() {
  return {
    statusCode: 200,
    body: null as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  } as any;
}

describe("/api/v1/sustainability/rebuild-score", () => {
  let restoreConsoleInfo = () => {};

  beforeEach(() => {
    vi.clearAllMocks();
    loadConfigMock.mockResolvedValue({ configRevision: 7, modelVersion: "synthetic-v1", configHash: "synthetic-config", weights: {} });
    vi.stubGlobal("fetch", () => { throw new Error("Unexpected network request"); });
    resolveSeasonIdMock.mockResolvedValue(20252026);
    const ids = Array.from({ length: 600 }, (_, index) => index + 1);
    loadPlayersForSnapshotMock.mockResolvedValue({
      ids,
      posMap: new Map(ids.map((id) => [id, "F"]))
    });
    detectSourceAdvanceMock.mockResolvedValue({
      shouldProcess: true,
      reason: "new_source_date"
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    restoreConsoleInfo();
  });

  it("uses the qualification writer only for the opt-in natural cron page", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const release = "a".repeat(40);
    vi.stubEnv("SUSTAINABILITY_QUALIFICATION_DATE", today);
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", release);
    runQualification.mockResolvedValue({ success: true, qualification_generation: "fixture" });
    const scheduled = {
      method: "GET", query: { season: "current", limit: "250", offset: "250" },
      headers: { "user-agent": "vercel-cron/1.0", authorization: "Bearer fixture-cron" },
    } as any;
    const cronRes = createMockRes();
    await rebuildScoreHandler(scheduled, cronRes);
    expect(cronRes.statusCode).toBe(200);
    expect(runQualification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ snapshot: today, season: 20252026, offset: 250, release }));
    expect(loadPlayersForSnapshotMock).not.toHaveBeenCalled();

    for (const manual of [
      { ...scheduled, query: { ...scheduled.query, snapshot_date: today, force: "true" } },
      { ...scheduled, headers: {} },
    ]) {
      const blocked = createMockRes();
      await rebuildScoreHandler(manual, blocked);
      expect(blocked.statusCode).toBe(409);
    }
    expect(runQualification).toHaveBeenCalledTimes(1);
  });

  function prepareSuccessfulPopulation() {
    const ids = Array.from({ length: 1001 }, (_, index) => index + 1);
    loadPlayersForSnapshotMock.mockResolvedValue({ ids, posMap: new Map(ids.map(id => [id, "F"])) });
    assertScorePrerequisitesMock.mockResolvedValue(undefined);
    buildScoreMock.mockImplementation(async (season, playerId, snapshot, _position, window) => ({
      row: {
        player_id: playerId, season_id: season, snapshot_date: snapshot,
        window_code: window.code, s_raw: 0, s_100: (playerId - 1) / 10,
        model_version: "synthetic-v1", config_hash: "synthetic-config", components: {}
      }
    }));
    scoreUpsertMock.mockResolvedValue({ error: null });
    distributionUpsertMock.mockResolvedValue({ error: null });
    supabaseFromMock.mockImplementation((table: string) => {
      if (table === "sustainability_distribution_snapshots") return { upsert: distributionUpsertMock };
      if (table !== "sustainability_scores") throw new Error(`Unexpected table ${table}`);
      const query: Record<string, any> = { upsert: scoreUpsertMock };
      for (const method of ["select", "gte", "lte", "eq", "order"]) query[method] = () => query;
      query.range = vi.fn().mockResolvedValue({ data: [], error: null });
      return query;
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    restoreConsoleInfo = () => info.mockRestore();
    return ids;
  }

  function expectCompletePopulation(rows: Array<{ player_id: number; window_code: string; sustainability_quintile?: number | null }>, ids: number[]) {
    const windows = ["l3", "l5", "l10", "l20"];
    const expected = new Set(ids.flatMap(id => windows.map(window => `${id}:${window}`)));
    expect(rows).toHaveLength(4004);
    expect(new Set(rows.map(row => `${row.player_id}:${row.window_code}`))).toEqual(expected);
    for (const window of windows) {
      const population = rows.filter(row => row.window_code === window);
      expect([0, 1, 2, 3, 4].map(quintile => population.filter(row => row.sustainability_quintile === quintile).length)).toEqual([201, 200, 200, 200, 200]);
      expect(population.find(row => row.player_id === 1001)?.sustainability_quintile).toBe(4);
    }
  }

  it("returns a structured prerequisite failure when window-z rows are missing", async () => {
    assertScorePrerequisitesMock.mockRejectedValue(
      new SustainabilityDependencyError(issue)
    );

    const req: any = {
      method: "GET",
      query: { season: "current", snapshot_date: "2026-03-21" }
    };
    const res = createMockRes();

    await handler(req, res);

    expect(res.statusCode).toBe(424);
    expect(res.body.success).toBe(false);
    expect(res.body.prerequisite).toEqual(issue);
    expect(res.body.dependencyError.message).toBe(issue.message);
  });

  it("returns a no-op receipt when the latest source cutoff is already processed", async () => {
    detectSourceAdvanceMock.mockResolvedValue({
      shouldProcess: false,
      reason: "source_already_processed",
      latest_source_date: "2026-03-21",
      latest_processed_source_date: "2026-03-21"
    });
    const res = createMockRes();

    await handler(
      { method: "GET", query: { season: "current" } } as any,
      res
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      skipped: true,
      reason: "source_already_processed"
    });
    expect(assertScorePrerequisitesMock).not.toHaveBeenCalled();
  });

  it("checks the requested offset batch and processes it when that batch is incomplete", async () => {
    detectSourceAdvanceMock.mockResolvedValue({
      shouldProcess: true,
      reason: "snapshot_batch_incomplete"
    });
    assertScorePrerequisitesMock.mockRejectedValue(
      new SustainabilityDependencyError(issue)
    );
    const res = createMockRes();

    await handler(
      {
        method: "GET",
        query: {
          season: "current",
          snapshot_date: "2026-10-17",
          limit: "250",
          offset: "250"
        }
      } as any,
      res
    );

    expect(detectSourceAdvanceMock).toHaveBeenCalledWith(expect.anything(), {
      snapshotDate: "2026-10-17",
      playerIds: Array.from({ length: 250 }, (_, index) => index + 251),
      windowCodes: ["l3", "l5", "l10", "l20"]
    });
    expect(res.body.skipped).toBeUndefined();
    expect(assertScorePrerequisitesMock).toHaveBeenCalledWith(
      20252026,
      "2026-10-17"
    );
  });

  it("does not consult the skip check when force=true", async () => {
    assertScorePrerequisitesMock.mockRejectedValue(
      new SustainabilityDependencyError(issue)
    );
    const res = createMockRes();

    await handler(
      { method: "GET", query: { season: "current", force: "true" } } as any,
      res
    );

    expect(detectSourceAdvanceMock).not.toHaveBeenCalled();
    expect(assertScorePrerequisitesMock).toHaveBeenCalled();
  });

  it("persists every player and window across all runAll batches with complete distribution receipts", async () => {
    const ids = prepareSuccessfulPopulation();
    const weights = { luck: { shp: -2, oishp: -3, ipp: -4, ppshp: -5 }, skill: { ixg60: 2, icf60: 3, hdcf60: 4 } };
    loadConfigMock.mockResolvedValue({ configRevision: 7, modelVersion: "synthetic-v1", configHash: "synthetic-config", weights });
    const res = createMockRes();
    await rebuildScoreHandler({ query: { snapshot_date: "2026-10-19", runAll: "true", limit: "250", verify_sample: "0" } } as any, res);
    expect(buildScoreMock.mock.calls).toHaveLength(4004);
    expect(buildScoreMock.mock.calls.every(call => call[6] === weights && call[7]?.modelVersion === "synthetic-v1" && call[7]?.configHash === "synthetic-config")).toBe(true);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, run_all: true, dry: false, processed_players: 1001, batches_processed: 5, rows_built: 4004, rows_upserted: 4004, write_chunks: 11, distribution_snapshots_persisted: 4 });
    const persisted = scoreUpsertMock.mock.calls.flatMap(([rows]) => rows);
    expectCompletePopulation(persisted, ids);
    expect(persisted.every(row => row.model_version === "synthetic-v1" && row.config_hash === "synthetic-config")).toBe(true);
    expect(scoreUpsertMock.mock.calls.map(([rows]) => rows.length)).toEqual([...Array(10).fill(400), 4]);
    for (const [, options] of scoreUpsertMock.mock.calls) expect(options.onConflict).toBe("player_id,snapshot_date,window_code");
    expect(distributionUpsertMock).toHaveBeenCalledOnce();
    const [distributions, options] = distributionUpsertMock.mock.calls[0];
    expect(options.onConflict).toBe("config_revision,season_id,snapshot_date,window_code");
    expect(distributions.map((row: any) => row.window_code)).toEqual(["l3", "l5", "l10", "l20"]);
    for (const row of distributions) {
      expect(row).toMatchObject({ config_revision: 7, model_version: "synthetic-v1", config_hash: "synthetic-config", snapshot_date: "2026-10-19", population_count: 1001, minimum: 0, maximum: 100, mean: 50, percentiles: { p20: 20, p50: 50, p80: 80 } });
      expect(res.body.distribution_snapshot[row.window_code]).toMatchObject({ count: 1001, minimum: 0, maximum: 100, mean: 50 });
    }
    expect(detectSourceAdvanceMock.mock.calls[0][1].playerIds).toEqual(ids);
  });

  it("builds the complete runAll population and quintiles in dry-run mode without database writes", async () => {
    const ids = prepareSuccessfulPopulation();
    const weights = { luck: { shp: -6, oishp: -7, ipp: -8, ppshp: -9 }, skill: { ixg60: 6, icf60: 7, hdcf60: 8 } };
    loadConfigMock.mockResolvedValue({ configRevision: 7, modelVersion: "synthetic-v1", configHash: "synthetic-config", weights });
    const res = createMockRes();
    await rebuildScoreHandler({ query: { snapshot_date: "2026-10-19", runAll: "true", limit: "250", verify_sample: "0", dry: "true" } } as any, res);
    expect(buildScoreMock.mock.calls).toHaveLength(4004);
    expect(buildScoreMock.mock.calls.every(call => call[6] === weights)).toBe(true);

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ success: true, dry: true, processed_players: 1001, batches_processed: 5, rows_built: 4004, rows_upserted: 0, write_chunks: 0, distribution_snapshots_persisted: 0, distribution_drift: null });
    expect(upsertScoresMock).toHaveBeenCalledOnce();
    const [prepared, dry] = upsertScoresMock.mock.calls[0];
    expect(dry).toBe(true);
    expectCompletePopulation(prepared, ids);
    expect(Object.values(res.body.distribution_snapshot)).toHaveLength(4);
    expect(Object.values(res.body.distribution_snapshot).every((distribution: any) => distribution.count === 1001 && distribution.mean === 50)).toBe(true);
    expect(supabaseFromMock).not.toHaveBeenCalled();
    expect(scoreUpsertMock).not.toHaveBeenCalled();
    expect(distributionUpsertMock).not.toHaveBeenCalled();
  });

  it("tags an empty thrown failure with the phase it followed and no score writes", async () => {
    loadPlayersForSnapshotMock.mockRejectedValue(new Error(""));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = createMockRes();

    await rebuildScoreHandler({ query: { season: "current", snapshot_date: "2026-10-19", offset: "0", limit: "250" } } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      success: false,
      message: "Dependency request failed.",
      error_source: "thrown",
      last_completed_phase: "resolve_season",
      score_writes_started: false,
      error_name: "Error",
      error_code: null,
      error_message_empty: true
    });
    expect(error).toHaveBeenCalledWith("rebuild-score error", expect.objectContaining({ last_completed_phase: "resolve_season", score_writes_started: false }));
    expect(upsertScoresMock).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("reports possible partial score writes when an offset-0 chunk fails after earlier chunks persist", async () => {
    prepareSuccessfulPopulation();
    scoreUpsertMock
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: "", code: "57014" } });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = createMockRes();

    await rebuildScoreHandler({ query: { snapshot_date: "2026-10-19", offset: "0", limit: "250", verify_sample: "0" } } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      success: false,
      error_source: "thrown",
      last_completed_phase: "verify_sample",
      score_writes_started: true,
      error_code: "57014",
      error_message_empty: true
    });
    expect(res.body.message).not.toBe("");
    // The first chunk stays written: the handler does not roll back or delete.
    expect(scoreUpsertMock).toHaveBeenCalledTimes(2);
    expect(scoreUpsertMock.mock.calls[0][0]).toHaveLength(400);
    error.mockRestore();
  });

  it("names the prerequisite read and its timings when a prerequisite statement times out (Dec 3 shape)", async () => {
    assertScorePrerequisitesMock.mockRejectedValue(Object.assign(
      { code: "57014", message: "canceling statement due to statement timeout" },
      { prerequisite_read: "sustainability_window_z",
        prerequisite_timings_ms: { player_baselines: 40, sustainability_priors: 30, sustainability_window_z: 8000 } }
    ));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = createMockRes();

    await rebuildScoreHandler({ query: { season: "current", snapshot_date: "2026-12-03", offset: "0", limit: "250" } } as any, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({
      error_source: "thrown",
      last_completed_phase: "incremental_source",
      score_writes_started: false,
      error_code: "57014",
      prerequisite_read: "sustainability_window_z",
      prerequisite_timings_ms: { player_baselines: 40, sustainability_priors: 30, sustainability_window_z: 8000 }
    });
    expect(error).toHaveBeenCalledWith("rebuild-score error", expect.objectContaining({ prerequisite_read: "sustainability_window_z" }));
    expect(upsertScoresMock).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("reports prerequisite timings on success and no prerequisite read on unrelated failures", async () => {
    prepareSuccessfulPopulation();
    assertScorePrerequisitesMock.mockResolvedValue({ player_baselines: 5, sustainability_priors: 4, sustainability_window_z: 6 });
    const ok = createMockRes();
    await rebuildScoreHandler({ query: { snapshot_date: "2026-10-19", offset: "0", limit: "250", verify_sample: "0" } } as any, ok);
    expect(ok.statusCode).toBe(200);
    expect(ok.body.prerequisite_timings_ms).toEqual({ player_baselines: 5, sustainability_priors: 4, sustainability_window_z: 6 });

    loadPlayersForSnapshotMock.mockRejectedValue(new Error(""));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = createMockRes();
    await rebuildScoreHandler({ query: { snapshot_date: "2026-10-19", offset: "0", limit: "250" } } as any, failed);
    expect(failed.body).toMatchObject({ prerequisite_read: null, prerequisite_timings_ms: null });
    error.mockRestore();
  });

  it("tags a structured prerequisite failure separately from thrown errors", async () => {
    assertScorePrerequisitesMock.mockRejectedValue(new SustainabilityDependencyError(issue));
    const res = createMockRes();

    await rebuildScoreHandler({ query: { season: "current", snapshot_date: "2026-03-21" } } as any, res);

    expect(res.statusCode).toBe(424);
    expect(res.body).toMatchObject({
      error_source: "structured_dependency",
      last_completed_phase: "incremental_source",
      score_writes_started: false
    });
  });
});
