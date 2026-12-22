import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { execFileSync } from "node:child_process";
import { captureProjectionInputs, interceptProjectionQuery, projectionInputHash, replayProjectionInputs } from "./inputCapture";
import { interceptProjectionQuery as interceptSharedQuery } from "./queryCaptureHook";
import { buildSeasonHistory, blendSeasonBootstrap, bootstrapSkaterLine, bootstrapGoalieLine,
  averageBootstrapStats, type SeasonBootstrap } from "./seasonBootstrap";
import { capturedGoalieStarts, projectionWritesHash } from "./gameRevisions";
import { applyDailyBoardEvidence, loadDailyBoardEvidence, resolveDailyBoardEvidence, type BoardAssertion, type DailyBoardEvidence, type BoardConflict, type BoardLineupEvidence } from "./dailyBoardEvidence";
import { roleTagFromRosterEvent, allocatePpToiByTeamOpportunity } from "./stages/skater-stage";
import { attachPreviousBoardForecast, boardGoalieForecast, boardSkaterForecast, integrateBoardParticipation, parseBoardScoringRequest, scoreBoardStats, scoreStarterBoardPayload, skaterParticipationFromEvidence } from "./starterBoardScoring";
import { goalieStartLabel, normalizeStartChartResponse } from "./startChartContract";
import { claimStarterBoardJobs, computeStarterBoardJob, dispatchStarterBoardJobs, drainStarterBoardQueue, STARTER_BOARD_LATENCY } from "./starterBoardQueue";
import { starterBoardCanaryGameIds, starterBoardFlags, starterBoardScopeAllowed } from "./starterBoardFlags";
import { exportFrozenBoardForecasts, exportFrozenGoalieCandidates, readFrozenBoardSource, type FrozenBoardSource } from "./starterBoardDataset";
import { buildGoalieCandidatesContract } from "./goalie/goalieCandidates";
import { optimizeToday, rankTodayStreams, type TodayPlayer, type TodayStream } from "./starterBoardPersonalization";
import { weightedAssignment } from "./weightedAssignment";
import * as forgeRunner from "./run-forge-projections";
import { buildStarterBoardOperationsReport, type BoardOperationalEvent } from "./starterBoardOperations";
import { boardComponentDecisions, boardReviewSchema, buildBoardValidationDisclosure, normalizeBoardValidationDisclosure,
  type BoardValidationPolicy, type BoardValidationReview } from "./starterBoardValidation";

describe("shared PP-role normalization", () => {
  it("preserves explicit missing/not-applicable states and never admits a raw role or source", () => {
    const unavailable = { value: null, status: "unavailable", reason: "current_role_evidence_unavailable", source: null };
    const notApplicable = { value: null, status: "not_applicable", reason: "not_applicable", source: null };
    const read = (powerPlayRole?: unknown) => normalizeStartChartResponse({ date: "2026-10-15", players: [{ player_id: 7,
      gameExpectation: { playerId: "7", scheduleRevision: "schedule-a", powerPlayRole, targets: {
        PP_POINTS: { expected: 0.8, allowedUses: { totals: true } },
      } } }] }).players[0].gameExpectation!;
    for (const role of [unavailable, notApplicable]) expect(read(role).powerPlayRole).toEqual(role);
    for (const role of [undefined, "PP1", { value: "PP1", status: "qualified", source: { privateBody: "secret" } },
      { ...notApplicable, value: "PP1" }, { ...notApplicable, source: { privateBody: "secret" } }]) {
      const normalized = read(role);
      expect(normalized.powerPlayRole).toEqual(unavailable);
      expect(normalized.targets.PP_POINTS.expected).toBe(0.8);
      expect(JSON.stringify(normalized)).not.toContain("secret");
    }
  });
});

describe("immutable daily-board forecast exports", () => {
  const fixture = (): FrozenBoardSource => {
    const game = { id: 1, date: "2026-10-10", type: 2, homeTeamId: 10, awayTeamId: 8 };
    const snapshot: any = { version: "forge-inputs-v1", runId: "run-1", slateDate: game.date, inputCutoff: "2026-10-10T20:00:00Z",
      decisionAsOf: "2026-10-10T20:00:02Z", capturedAt: "2026-10-10T20:00:03Z", codeVersion: "commit-1", modelMode: "baseline",
      horizonGames: 1, gameIds: [1], replayClassification: "captured_live", outputHash: "output", goalieStarts: [],
      reads: [{ request: [{ method: "from", args: ["games"] }], receivedAt: "2026-10-10T20:00:01Z", result: { data: [game], error: null } },
        { request: [{ method: "from", args: ["players"] }], receivedAt: "2026-10-10T20:00:02Z",
          result: { data: [{ id: 1, team_id: 10, position: "C" }, { id: 3, team_id: 8, position: "G" }], error: null } }] };
    return { game, frozen: { game_id: 1, revision_id: "revision-1", scheduled_start_at: "2026-10-10T23:00:00Z", frozen_at: "2026-10-10T23:01:00Z" },
      observation: { id: "snapshot-1", provider: "forge", dataset_key: "forge-run-inputs-v1", entity_key: "run-1",
        available_at: snapshot.capturedAt, payload_hash: projectionInputHash(snapshot), payload: snapshot },
      revision: { id: "revision-1", game_id: 1, run_id: "run-1", input_snapshot_id: "snapshot-1", slate_date: game.date,
        decision_as_of: snapshot.decisionAsOf, published_at: "2026-10-10T20:00:04Z", payload: { codeVersion: "commit-1", modelMode: "baseline",
          players: [{ run_id: "run-1", game_id: 1, horizon_games: 1, player_id: 1, team_id: 10,
            proj_goals_es: 0.2, proj_goals_pp: 0.1, proj_goals_pk: 0, proj_assists_es: 0.3, proj_assists_pp: 0.2, proj_assists_pk: 0,
            proj_shots_es: 2, proj_shots_pp: 0.5, proj_shots_pk: 0.1, proj_hits: 2, proj_blocks: 1, proj_pim: null,
            proj_toi_es_seconds: 900, proj_toi_pp_seconds: 120, proj_toi_pk_seconds: 60,
            uncertainty: { model: { skater_selection: { production_conditioning: "conditional_playing" } } } }],
          goalies: [{ run_id: "run-1", game_id: 1, horizon_games: 1, team_id: 8, goalie_id: 3, uncertainty: { daily_board_candidates: [
            { playerId: 3, startingProbability: 0.25, conditional: { SHOTS_AGAINST_GOALIE: 30, SAVES_GOALIE: 28,
              GOALS_AGAINST_GOALIE: 2, WINS_GOALIE: 0.6, SHUTOUTS_GOALIE: 0.1 } },
          ] } }],
        } } };
  };
  it("exports the frozen checkpoint with serving semantics and no invented comparators", () => {
    const source = fixture();
    const output = exportFrozenBoardForecasts(source);
    expect(exportFrozenBoardForecasts(source)).toEqual(output);
    expect(output.rows.find((row) => row.player_id === 1 && row.target_key === "FANTASY_POINTS")).toMatchObject({
      estimates: { forge: 3.37 }, conditioning: "conditional_playing", revision_id: "revision-1",
      issued_at: "2026-10-10T20:00:04Z", maximum_feature_available_at: "2026-10-10T20:00:02.000Z",
    });
    expect(output.rows.find((row) => row.player_id === 3 && row.target_key === "FANTASY_POINTS" && row.conditioning === "unconditional")?.estimates.forge).toBe(1.575);
    expect(output.rows.filter((row) => row.target_key === "goalie_start")).toHaveLength(1);
    expect(output.rows.some((row) => row.player_id === 1 && row.conditioning === "unconditional")).toBe(false);
    expect(output.manifest).toMatchObject({ completeParticipationCandidatePool: false, promotionEligible: false,
      exclusions: expect.arrayContaining([{ playerId: 1, target: "participation", reason: "participation_estimate_missing" }]) });
    expect(output.rows.every((row) => !Object.hasOwn(row, "outcome") && Object.keys(row.estimates).join() === "forge")).toBe(true);
  });
  it("excludes missing or conflicting pregame membership instead of using postgame teams", () => {
    const source = fixture();
    (source.observation.payload.reads[1].result as any).data.push({ id: 1, team_id: 8 });
    source.observation.payload_hash = projectionInputHash(source.observation.payload);
    const output = exportFrozenBoardForecasts(source);
    expect(output.rows.some((row) => row.player_id === 1)).toBe(false);
    expect(output.manifest.exclusions).toContainEqual({ playerId: 1, reason: "pregame_membership_missing_or_conflicting" });
  });
  it("rejects changed snapshots, substituted revisions, reconstructions, and late publication", () => {
    for (const mutate of [
      (source: FrozenBoardSource) => { source.observation.payload.codeVersion = "changed"; },
      (source: FrozenBoardSource) => { source.frozen.revision_id = "newer-revision"; },
      (source: FrozenBoardSource) => { source.observation.payload.replayClassification = "historical_reconstruction"; source.observation.payload_hash = projectionInputHash(source.observation.payload); },
      (source: FrozenBoardSource) => { source.revision.published_at = "2026-10-10T23:00:00Z"; },
      (source: FrozenBoardSource) => { source.observation.payload.reads[0].receivedAt = "2026-10-10T21:00:00Z"; source.observation.payload_hash = projectionInputHash(source.observation.payload); },
    ]) { const source = fixture(); mutate(source); expect(() => exportFrozenBoardForecasts(source)).toThrow(); }
  });
  it("reads only the explicitly frozen revision and its source observation", async () => {
    const source = fixture();
    const records: Record<string, unknown> = { games: source.game, forge_final_pregame_revisions: source.frozen,
      forge_game_revisions: source.revision, player_forecast_source_observations: source.observation };
    const filters: unknown[] = [];
    const from = vi.fn((table: string) => {
      const query: any = { select: () => query, eq: (key: string, value: unknown) => { filters.push([table, key, value]); return query; },
        single: async () => ({ data: records[table], error: null }) };
      return query;
    });
    expect(await readFrozenBoardSource({ from }, "2026-10-10", 1)).toEqual(source);
    expect(from.mock.calls.map(([table]) => table)).toEqual(Object.keys(records));
    expect(filters).toContainEqual(["forge_game_revisions", "id", "revision-1"]);
    expect(filters).toContainEqual(["player_forecast_source_observations", "id", "snapshot-1"]);
    from.mockClear();
    await expect(readFrozenBoardSource({ from }, "2026-02-01", 1)).rejects.toThrow("holdout");
    expect(from).not.toHaveBeenCalled();
  });
  describe("canonical frozen goalie population", () => {
    const canonicalFixture = () => {
      const source = fixture();
      (source.observation.payload.reads[1].result as any).data.push({ id: 4, team_id: 8, position: "G" }, { id: 5, team_id: 8, position: "G" });
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      const row = source.revision.payload.goalies[0];
      row.as_of_date = source.game.date; row.opponent_team_id = 10;
      row.uncertainty.goalie_candidates = buildGoalieCandidatesContract({ gameId: 1, teamId: 8,
        teamWinProbability: 0.6, teamWinSource: "fixture_team_probability",
        issuance: { run_id: "run-1", as_of_date: source.game.date, issued_at: "2026-10-10T20:00:02.500001Z",
          information_cutoff_at: source.observation.payload.inputCutoff, starter_labels: null },
        candidates: [0.6, 0.2, 0.1].map((probability, i) => ({ goalieId: i + 3, startProbability: probability,
          startProbabilityStatus: "uncalibrated_model", confirmationEvidenceIds: [],
          ifStarts: { shotsAgainst: 30, saves: 28, goalsAllowed: 2, shutoutProbability: 0.1, modeledSavePct: 28 / 30 },
          creditedWinIfStarts: i === 2 ? null : 0.54 - i / 10, unconditionalCreditedWin: i === 2 ? null : 0.2 })) });
      return source;
    };
    it("exports every canonical candidate and unknown mass without legacy Win substitution or qualification", () => {
      const source = canonicalFixture(), before = JSON.stringify(source);
      const exported = exportFrozenGoalieCandidates(source);
      expect(exportFrozenGoalieCandidates(source)).toEqual(exported);
      expect(JSON.stringify(source)).toBe(before);
      expect(exported.rows.map(row => [row.goalie_id, row.rank, row.start_probability])).toEqual([[3, 1, 0.6], [4, 2, 0.2], [5, 3, 0.1]]);
      expect(exported.rows[0]).toMatchObject({ game_id: 1, team_id: 8, opponent_team_id: 10, credited_win_if_starts: 0.54,
        issued_at: "2026-10-10T20:00:02.500001Z", evaluation_exclusions: { goalie_start: [], goalie_credited_win_if_starting: [] } });
      expect(exported.teams.find(team => team.team_id === 8)).toMatchObject({ candidate_count: 3, start_probability_mass: 0.9,
        unresolved_start_mass: 0.1, team_win_probability: 0.6, reason: null });
      expect(exported.teams.find(team => team.team_id === 10)).toMatchObject({ candidate_count: null, unresolved_start_mass: null, reason: "goalie_projection_missing" });
      expect(exported.manifest).toMatchObject({ version: "forge-goalie-frozen-candidates-v1", population: "declared_candidate_goalie_game",
        promotionEligible: false, completeCandidateUniverse: false, completeTeamCoverage: false, sourceHash: projectionInputHash(source),
        targets: { goalie_credited_win_if_starting: { conditioning: "official_start", nonstarterOutcome: "excluded" } } });
      expect(exported.rows.every(row => !Object.hasOwn(row, "outcome"))).toBe(true);
      // The existing Start Chart export keeps its explicitly different serving population and value.
      expect(exportFrozenBoardForecasts(source).rows.find(row => row.player_id === 3 && row.target_key === "WINS_GOALIE"
        && row.conditioning === "conditional_start")?.estimates.forge).toBe(0.6);
      delete source.revision.payload.goalies[0].uncertainty.daily_board_candidates;
      expect(exportFrozenGoalieCandidates(source).rows).toEqual(exported.rows);
      expect(exportFrozenBoardForecasts(source).rows.filter(row => row.population === "goalie")).toEqual([]);
    });
    it("keeps null distinct from zero and marks each target independently", () => {
      const source = canonicalFixture(), candidates = source.revision.payload.goalies[0].uncertainty.goalie_candidates.rows;
      candidates[0].if_starts.credited_win_prob = 0;
      const exported = exportFrozenGoalieCandidates(source);
      expect(exported.rows[0].credited_win_if_starts).toBe(0);
      expect(exported.rows[0].evaluation_exclusions.goalie_credited_win_if_starting).toEqual([]);
      expect(exported.rows[2]).toMatchObject({ credited_win_if_starts: null, evaluation_exclusions: { goalie_start: [],
        goalie_credited_win_if_starting: ["credited_win_probability_unavailable"] } });
      const legacyOnly = canonicalFixture(); delete legacyOnly.revision.payload.goalies[0].uncertainty.goalie_candidates;
      const missing = exportFrozenGoalieCandidates(legacyOnly);
      expect(missing.rows).toEqual([]);
      expect(missing.teams.find(team => team.team_id === 8)).toMatchObject({ reason: "canonical_candidate_contract_missing", candidate_count: null });
    });
    it("retains membership exclusions and missing cutoffs without dropping candidates or renormalizing", () => {
      const source = canonicalFixture();
      (source.observation.payload.reads[1].result as any).data = [{ id: 3, team_id: 8 }, { id: 4, team_id: 8 }, { id: 4, team_id: 10 }];
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      const exported = exportFrozenGoalieCandidates(source);
      expect(exported.rows).toHaveLength(3);
      expect(exported.rows[0].evaluation_exclusions.goalie_start).toEqual([]);
      expect(exported.rows.slice(1).every(row => row.evaluation_exclusions.goalie_start.includes("pregame_membership_missing_or_conflicting"))).toBe(true);
      expect(exported.teams.find(team => team.team_id === 8)?.unresolved_start_mass).toBe(0.1);
      source.revision.payload.goalies[0].uncertainty.goalie_candidates.issuance.information_cutoff_at = null;
      expect(exportFrozenGoalieCandidates(source).rows.every(row => row.evaluation_exclusions.goalie_start.includes("candidate_cutoff_missing"))).toBe(true);
      source.game.type = 1;
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      expect(exportFrozenGoalieCandidates(source).rows.every(row => row.evaluation_exclusions.goalie_start.includes("regular_season_required"))).toBe(true);
    });
    it("preserves zero, wire rounding and a known empty declared pool", () => {
      const source = canonicalFixture(), contract = source.revision.payload.goalies[0].uncertainty.goalie_candidates;
      contract.rows.forEach((row: any) => { row.start_probability = 0.333333; });
      contract.start_probability_mass = 1; contract.unresolved_start_mass = 0;
      expect(exportFrozenGoalieCandidates(source).rows.map(row => row.start_probability)).toEqual([0.333333, 0.333333, 0.333333]);
      contract.rows[0].start_probability = 0; contract.start_probability_mass = 0.666666; contract.unresolved_start_mass = 0.333334;
      expect(exportFrozenGoalieCandidates(source).rows[0].start_probability).toBe(0);
      contract.rows = []; contract.start_probability_mass = 0; contract.unresolved_start_mass = 1;
      const empty = exportFrozenGoalieCandidates(source);
      expect(empty.rows).toEqual([]);
      expect(empty.teams.find(team => team.team_id === 8)).toMatchObject({ candidate_count: 0, selected_goalie_id: null,
        start_probability_mass: 0, unresolved_start_mass: 1, reason: "no_declared_candidates" });
    });
    it("keeps confirmed probabilities raw and records contradictory captured positions", () => {
      const source = canonicalFixture(), candidate = source.revision.payload.goalies[0].uncertainty.goalie_candidates.rows[0];
      candidate.start_probability_status = "confirmed_evidence";
      expect(exportFrozenGoalieCandidates(source).rows[0].evaluation_exclusions.goalie_start).toContain("confirmation_evidence_missing");
      candidate.confirmation_evidence_ids = ["news-revision-1"];
      expect(exportFrozenGoalieCandidates(source).rows[0]).toMatchObject({ start_probability: 0.6,
        confirmation_evidence_ids: ["news-revision-1"], evaluation_exclusions: { goalie_start: [] } });
      (source.observation.payload.reads[1].result as any).data.find((player: any) => player.id === 3).position = "C";
      (source.observation.payload.reads[1].result as any).data.push({ id: 3, team_id: 8, position: "G" });
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      expect(exportFrozenGoalieCandidates(source).rows[0].evaluation_exclusions.goalie_start).toContain("captured_position_conflict");
    });
    it.each([
      ["outer run", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].run_id = "other"; }],
      ["outer opponent", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].opponent_team_id = 8; }],
      ["outer date", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].as_of_date = "2026-10-11"; }],
      ["horizon", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].horizon_games = 2; }],
      ["duplicate team", (s: FrozenBoardSource) => { s.revision.payload.goalies.push(s.revision.payload.goalies[0]); }],
      ["revision", (s: FrozenBoardSource) => { s.frozen.revision_id = "another"; }],
      ["snapshot hash", (s: FrozenBoardSource) => { s.observation.payload_hash = "0".repeat(64); }],
      ["canonical identity", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.game_id = 2; }],
      ["candidate run", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.issuance.run_id = "other"; }],
      ["candidate cutoff", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.issuance.information_cutoff_at = "2026-10-10T20:00:00.000001Z"; }],
      ["candidate probability", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.rows[0].start_probability = 1.1; }],
      ["cross-team candidate", (s: FrozenBoardSource) => { const row = structuredClone(s.revision.payload.goalies[0]);
        row.team_id = 10; row.opponent_team_id = 8; row.uncertainty.goalie_candidates.team_id = 10; s.revision.payload.goalies.push(row); }],
      ["candidate duplicate", (s: FrozenBoardSource) => { const c = s.revision.payload.goalies[0].uncertainty.goalie_candidates; c.rows[1].goalie_id = 3; }],
      ["candidate unsafe id", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.rows[0].goalie_id = 2 ** 53; }],
      ["duplicate rank", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.rows[1].rank = 1; }],
      ["unresolved mass", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.unresolved_start_mass = 0; }],
      ["declared mass", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.start_probability_mass = 1; }],
      ["invalid Win", (s: FrozenBoardSource) => { s.revision.payload.goalies[0].uncertainty.goalie_candidates.rows[0].if_starts.credited_win_prob = 1.1; }],
    ] as const)("rejects %s corruption", (_name, mutate) => {
      const source = canonicalFixture(); mutate(source); expect(() => exportFrozenGoalieCandidates(source)).toThrow();
    });
    it("preserves microseconds and rejects post-cutoff or impossible candidate clocks", () => {
      const source = canonicalFixture();
      source.observation.payload.reads[1].receivedAt = "2026-10-10T20:00:02.000001Z";
      source.observation.payload.decisionAsOf = source.revision.decision_as_of = "2026-10-10T20:00:02.000001Z";
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      expect(exportFrozenGoalieCandidates(source).manifest.maximumFeatureReceivedAt).toBe("2026-10-10T20:00:02.000001Z");
      source.observation.payload.decisionAsOf = source.revision.decision_as_of = "2026-10-10T20:00:02.000000Z";
      source.observation.payload_hash = projectionInputHash(source.observation.payload);
      expect(() => exportFrozenGoalieCandidates(source)).toThrow("cutoff");
      for (const value of ["2026-10-10T20:00:03.000001Z", "2026-10-10T20:00:02.5000001Z", "2026-10-10T23:00:00Z"]) {
        const changed = canonicalFixture(); changed.revision.payload.goalies[0].uncertainty.goalie_candidates.issuance.issued_at = value;
        expect(() => exportFrozenGoalieCandidates(changed)).toThrow();
      }
    });
  });
  it("writes a private CLI artifact and verifies exact retries without rewriting", () => {
    const directory = mkdtempSync(join(tmpdir(), "starter-board-export-"));
    try {
      const input = join(directory, "source.json"), output = join(directory, "output");
      writeFileSync(input, JSON.stringify(fixture()));
      const args = [require.resolve("ts-node/dist/bin"), "--transpile-only", "--compiler-options", '{"module":"commonjs","moduleResolution":"node"}',
        resolvePath("scripts/export-starter-board-forecasts.ts"), "2026-10-10", "1", output, "--source", input];
      const options = { encoding: "utf8" as const, env: { ...process.env, NODE_PATH: process.cwd() }, timeout: 10000 };
      const first = JSON.parse(execFileSync(process.execPath, args, options));
      expect(first).toMatchObject({ sourceOrigin: "provided_capture", revisionId: "revision-1", evaluatedPlayers: 2, promotionEligible: false });
      const before = statSync(join(output, "manifest.json")).mtimeMs;
      expect(JSON.parse(execFileSync(process.execPath, args, options))).toEqual(first);
      expect(statSync(join(output, "manifest.json")).mtimeMs).toBe(before);
      expect(statSync(output).mode & 0o777).toBe(0o700);
      expect(statSync(join(output, "source.json")).mode & 0o777).toBe(0o600);
      const manifest = JSON.parse(readFileSync(join(output, "manifest.json"), "utf8"));
      expect(manifest.files["forecasts.jsonl"]).toMatch(/^[a-f0-9]{64}$/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }, 20000);
});

describe("Starter Board release and review disclosure", () => {
  const policy: BoardValidationPolicy = { version: "starter-board-policy-v1", featureDefinitionHash: "a".repeat(64),
    candidateRuleHash: "b".repeat(64), refitPolicyHash: "c".repeat(64), components: [
      { component: "participation", baselineId: "FORGE", primaryTarget: "participation", primaryMetric: "brier", protectedMetrics: [{ target: "participation", metric: "log_loss" }], probability: true },
    ] };
  const review = (): BoardValidationReview => ({ contractVersion: "starter-board-review-v1", evaluationVersion: "daily-v1",
    policyHash: "a".repeat(64), dataHash: "b".repeat(64), forecastHash: "c".repeat(64), asOf: "2026-11-05T20:00:00Z",
    windowStart: "2026-10-07", windowEnd: "2026-11-05", evidenceClass: "captured_live", gameType: "regular_season",
    settledGames: 200, settledSlates: 30, settledForecasts: 1000, metrics: [{ target: "participation", metric: "brier", value: 0.1, samples: 1000 }],
    comparisons: [{ component: "participation", candidateId: "logistic-v1", baselineId: "FORGE", games: 200, slates: 30,
      primaryTarget: "participation", primaryMetric: "brier", baselineLoss: 0.2, candidateLoss: 0.19, improvementLow95: 0.002, improvementHigh95: 0.02,
      secondary: [{ target: "participation", metric: "log_loss", relativeDegradation: 0.01, lower95: -0.01, upper95: 0.015 }], positiveLabels: 800, negativeLabels: 200 }],
  });
  it("requires all frozen policy, sample, paired improvement and probability-label gates", () => {
    expect(boardComponentDecisions(review(), policy)[0].decision).toBe("eligible_for_promotion_review");
    for (const patch of [{ games: 199 }, { slates: 29 }, { candidateLoss: 0.199 }, { improvementLow95: 0 }, { negativeLabels: 0 },
      { primaryMetric: "mae" as const }, { baselineId: "different-baseline" }, { primaryTarget: "different-target" },
      { secondary: [{ target: "participation", metric: "mae" as const, relativeDegradation: 0, lower95: 0, upper95: 0 }] },
      { secondary: [{ target: "participation", metric: "log_loss" as const, relativeDegradation: 0.03, lower95: 0.01, upper95: 0.04 }] }]) {
      const report = review(); report.comparisons[0] = { ...report.comparisons[0], ...patch };
      expect(boardComponentDecisions(report, policy)[0].decision).toBe("retain_serving_component");
    }
    expect(boardComponentDecisions({ ...review(), evidenceClass: "historical_reconstruction" }, policy)[0].decision).toBe("retain_serving_component");
    expect(boardComponentDecisions({ ...review(), gameType: "preseason" }, policy)[0].decision).toBe("retain_serving_component");
  });
  it("rejects protected holdout reuse and inconsistent report evidence", () => {
    expect(boardReviewSchema.safeParse({ ...review(), windowStart: "2026-01-02" }).success).toBe(false);
    expect(boardReviewSchema.safeParse({ ...review(), settledGames: 199 }).success).toBe(false);
    expect(boardReviewSchema.safeParse({ ...review(), windowEnd: "2026-11-31" }).success).toBe(false);
    expect(boardReviewSchema.safeParse(review()).success).toBe(true);
  });
  it("does not turn elapsed time or live slates into settled samples or calibrated intervals", () => {
    const result = buildBoardValidationDisclosure({ startedOn: "2026-10-07", liveRegularSlates: 35 }, "2026-11-06");
    expect(result).toMatchObject({ status: "collecting_evidence", elapsedDays: 31, evaluatedGames: null,
      latestReview: null, distributionStatus: "means_only_unvalidated" });
    expect(result.milestones).toEqual([{ day: 14, dueOn: "2026-10-20", status: "due" }, { day: 30, dueOn: "2026-11-05", status: "due" }]);
    expect(buildBoardValidationDisclosure(null, "2026-11-06").milestones.every((row) => row.status === "awaiting_launch")).toBe(true);
  });
  it("publishes safe measured fields without leaking private registry/artifact data or activating challengers", () => {
    const result = buildBoardValidationDisclosure({ startedOn: "2026-10-07", liveRegularSlates: 30,
      release: { id: "release-1", release_key: "board-v1", code_version: "sha-1", model_identity: "FORGE", evaluation_version: "daily-v1",
        policy_hash: "a".repeat(64), policy, privatePath: "/private/dataset" },
      reviews: [{ id: "review-1", kind: "day30", report_hash: "d".repeat(64), report: review(), secret: "private-token" }],
    }, "2026-11-06", false, () => false);
    expect(result).toMatchObject({ status: "review_available", evaluatedGames: 200, evaluatedSlates: 30, evaluatedForecasts: 1000,
      servingDecision: "forge_retained_pending_review", distributionStatus: "means_only_unvalidated" });
    expect(result.milestones[1].status).toBe("published");
    expect(JSON.stringify(result)).not.toMatch(/private-token|privatePath|featureDefinitionHash/);
    expect(normalizeBoardValidationDisclosure({ ...result, secret: "private-token" })).toEqual(result);
    expect(normalizeBoardValidationDisclosure({ status: "review_available", evaluatedGames: -1 })?.status).toBe("unavailable");
  });
});

describe("Starter Board operational evidence", () => {
  const at = (seconds: number) => new Date(Date.parse("2026-10-10T12:00:00Z") + seconds * 1000).toISOString();
  const event = (overrides: Partial<BoardOperationalEvent> = {}): BoardOperationalEvent => ({
    eventId: "event-1", newsKey: overrides.eventId ?? "event-1", changeKey: overrides.eventId ?? "event-1", gameId: 1, slateDate: "2026-10-10", gameType: 2, queueVersion: 1, categories: ["pp"],
    sourcePublishedAt: at(-90), receivedAt: at(-60), acceptedAt: at(0), firstDispatchedAt: at(30),
    successfulDispatchAt: at(30), inputCutoff: at(31), calculationStartedAt: at(32), calculationCompletedAt: at(150),
    publishedAt: at(152), browserRenderedAt: at(175), visibilityReceivedAt: at(180), revisionId: "revision-1", runId: "run-1", ...overrides,
  });
  const report = (events: BoardOperationalEvent[], asOf = at(600)) => buildStarterBoardOperationsReport({ events, from: at(0), until: asOf, asOf });
  it("separates provider delay from acceptance and uses a conservative visibility receipt", () => {
    const result = report([event()]);
    expect(result.events[0]).toMatchObject({ providerDelayMs: 30_000, receiptToAcceptanceMs: 60_000,
      acceptanceToVisibleUpperBoundMs: 180_000, calculationMs: 118_000, status: "delivered_on_time" });
    expect(result.cohorts.regularSeason.acceptanceToVisibleUpperBoundMs).toEqual({ samples: 1, p50: 180_000, p95: 180_000, p99: 180_000 });
    expect(result.reviewStatus).toBe("insufficient_operational_evidence");
  });
  it("counts missing visibility as a failure after 300 seconds and retains every breach", () => {
    const missing = event({ eventId: "missing", visibilityReceivedAt: null, browserRenderedAt: null });
    const late = event({ eventId: "late", visibilityReceivedAt: at(301) });
    const result = report([event(), missing, late]);
    expect(result.cohorts.regularSeason).toMatchObject({ acceptedEvents: 3, evaluatedEvents: 3, onTimeShare: 1 / 3,
      lateEvents: 1, unobservedOverdueEvents: 1, acceptanceToVisibleUpperBoundMs: { samples: 2, p95: 301_000 } });
    expect(result.breaches.map((row) => row.eventId)).toEqual(["late", "missing"]);
    expect(report([missing], at(299)).cohorts.regularSeason).toMatchObject({ pendingEvents: 1, evaluatedEvents: 0, onTimeShare: null });
    expect(report([missing], at(300)).cohorts.regularSeason.unobservedOverdueEvents).toBe(1);
  });
  it("cannot pass with empty, preseason-only or missing-category evidence", () => {
    expect(report([]).cohorts.regularSeason.measuredTargetMet).toBe(false);
    const rows = Array.from({ length: 100 }, (_, index) => event({ eventId: String(index), categories: ["pp", "goalie", "availability"] }));
    expect(report(rows.map((row) => ({ ...row, gameType: 1 }))).reviewStatus).toBe("insufficient_operational_evidence");
    expect(report(rows.map((row) => ({ ...row, categories: ["pp"] }))).reviewStatus).toBe("insufficient_operational_evidence");
    expect(report(rows).reviewStatus).toBe("operational_target_met_for_window");
    expect(report(rows).cohorts.regularSeason.byCategory.pp).toBe(100);
  });
  it("keeps unknown provider time and impossible timing explicit without dropping events", () => {
    const result = report([event({ sourcePublishedAt: null }), event({ eventId: "invalid", visibilityReceivedAt: at(100) })]);
    expect(result.events.find((row) => row.eventId === "event-1")?.providerDelayMs).toBeNull();
    expect(result.cohorts.regularSeason).toMatchObject({ acceptedEvents: 2, evaluatedEvents: 2, invalidTimingEvents: 1, onTimeShare: 0.5 });
    expect(result.breaches[0].timingIssues).toContain("invalid_visibility_sequence");
  });
  it("does not turn reposts into independent samples or reset their first acceptance deadline", () => {
    const rows = Array.from({ length: 100 }, (_, index) => event({ eventId: String(index), newsKey: "same-report", changeKey: "same-assertions",
      acceptedAt: at(index), firstDispatchedAt: at(index + 30), successfulDispatchAt: at(index + 30), inputCutoff: at(index + 31),
      calculationStartedAt: at(index + 32), calculationCompletedAt: at(index + 150), publishedAt: at(index + 152),
      visibilityReceivedAt: at(350), categories: ["pp", "goalie", "availability"] }));
    const result = report(rows);
    expect(result.cohorts.regularSeason).toMatchObject({ acceptedEvents: 100, uniqueNewsEvents: 1, repostEvents: 99,
      evaluatedEvents: 1, onTimeShare: 0, sampleGateMet: false });
    expect(result.breaches).toHaveLength(1);
    expect(result.breaches[0].eventId).toBe("0");
    expect(report(rows.map((row) => ({ ...row, newsKey: null }))).reviewStatus).toBe("insufficient_operational_evidence");
    const changes = report(rows.map((row) => ({ ...row, changeKey: row.eventId })));
    expect(changes.cohorts.regularSeason).toMatchObject({ uniqueNewsEvents: 100, repostEvents: 0, independentReports: 1, sampleGateMet: false });
  });
  it("is deterministic, rejects duplicate rows, and enforces declared cutoff windows", () => {
    const rows = [event(), event({ eventId: "event-2", queueVersion: 2 })];
    expect(report(rows)).toEqual(report([...rows].reverse()));
    expect(() => report([event(), event()])).toThrow("Duplicate");
    expect(() => report([event({ acceptedAt: at(-1) })])).toThrow("outside");
    expect(() => report([event({ acceptedAt: "2026-10-10T12:00:00" })])).toThrow("timezone");
    expect(report([event({ visibilityReceivedAt: at(700) })]).cohorts.regularSeason.invalidTimingEvents).toBe(1);
  });
});

describe("today-only eligible lineup assignment", () => {
  const player = (id: string, value: number, eligiblePositions: string[], overrides: Partial<TodayPlayer> = {}): TodayPlayer => ({
    id, value, eligiblePositions, selectedPosition: "BN", lock: "unlocked", valueBasis: "unconditional", identityVerified: true, canDrop: true, ...overrides,
  });
  const slots = [{ id: "C1", position: "C" }, { id: "LW1", position: "LW" }];
  it("finds the maximum across flexible eligibility instead of greedily filling slots", () => {
    const roster = [player("flex", 10, ["C", "LW"]), player("center", 9, ["C"]), player("wing", 1, ["LW"])];
    const result = optimizeToday({ slots, roster });
    expect(result.status).toBe("complete");
    expect(result.expectedValue).toBe(19);
    expect(result.assignments.map((row) => row.playerId)).toEqual(["center", "flex"]);
    expect(optimizeToday({ slots, roster: [...roster].reverse() })).toEqual(result);
  });
  it("preserves locked active/bench players and inactive slots, and excludes goalies from Util", () => {
    const result = optimizeToday({ slots: [...slots, { id: "U1", position: "Util" }], roster: [
      player("locked", 1, ["C"], { selectedPosition: "C", lock: "locked" }),
      player("locked-bench", 20, ["C", "LW"], { lock: "locked" }),
      player("injured", 30, ["LW"], { selectedPosition: "IR" }), player("goalie", 50, ["G"]),
      player("wing", 4, ["LW"]), player("defender", 3, ["D"]),
    ] });
    expect(result.expectedValue).toBe(8);
    expect(result.assignments.find((row) => row.id === "C1")).toMatchObject({ playerId: "locked", preserved: true });
    expect(result.preservedPlayers.map((row) => row.playerId)).toEqual(["injured", "locked", "locked-bench"]);
  });
  it("labels incomplete calculations and preserves active players with missing estimates or lock rules", () => {
    const result = optimizeToday({ slots, roster: [
      player("unknown-production", 10, ["C"], { selectedPosition: "C", valueBasis: "conditional" }),
      player("unknown-lock", 3, ["LW"], { selectedPosition: "LW", lock: "unknown" }), player("replacement", 50, ["C", "LW"]),
    ] });
    expect(result.status).toBe("incomplete");
    expect(result.expectedValue).toBeNull();
    expect(result.assignments.every((row) => row.preserved)).toBe(true);
  });
  it("computes incremental streaming gain with a legal drop and refuses inferred free agents", () => {
    const roster = [player("center", 9, ["C"]), player("wing", 1, ["LW"])];
    const candidate: TodayStream = { ...player("new-wing", 5, ["LW"]), availability: "free_agent", usableToday: true };
    const args = { slots, roster, openRosterSpots: 0, candidates: [candidate] };
    expect(rankTodayStreams(args)[0]).toMatchObject({ incrementalValue: 4, dropPlayerId: "wing" });
    for (const availability of ["waivers", "rostered", "unknown"] as const) {
      expect(rankTodayStreams({ ...args, candidates: [{ ...candidate, availability }] })[0].incrementalValue).toBeNull();
    }
    expect(rankTodayStreams({ ...args, candidates: [{ ...candidate, usableToday: null }] })[0].incrementalValue).toBeNull();
    expect(rankTodayStreams({ ...args, roster: roster.map((row) => ({ ...row, canDrop: false })) })[0].incrementalValue).toBeNull();
  });
  it("matches an exhaustive small-roster oracle for multi-position, negative and tied values", () => {
    const testSlots = [...slots, { id: "U1", position: "Util" }];
    for (let sample = 0; sample < 30; sample++) {
      const roster = Array.from({ length: 5 }, (_, index) => player(String(index), ((sample * 7 + index * 3) % 13) - 3,
        index % 2 ? ["C", "LW", "Util"] : ["C", "Util"]));
      const enumerate = (slot: number, used: Set<string>): number => {
        if (slot === testSlots.length) return 0;
        return Math.max(enumerate(slot + 1, used), ...roster.filter((row) => !used.has(row.id)
          && row.eligiblePositions.includes(testSlots[slot].position)).map((row) => row.value! + enumerate(slot + 1, new Set([...used, row.id]))));
      };
      expect(optimizeToday({ slots: testSlots, roster }).expectedValue).toBe(enumerate(0, new Set()));
    }
  });
  it("matches an exhaustive weighted oracle with negative values and empty slots", () => {
    const positions = ["C", "LW", "UTIL"];
    const candidates = [
      { positions: ["C", "LW"], value: -2 },
      { positions: ["C"], value: 5 },
      { positions: ["LW", "UTIL"], value: 4 },
      { positions: ["UTIL"], value: -1 },
    ];
    const weight = (slot: string, candidate: typeof candidates[number]) => candidate.positions.includes(slot) ? candidate.value : null;
    const chosen = weightedAssignment(positions, candidates, weight);
    const actual = chosen.reduce((sum, row) => sum + (row.playerIndex === null ? 0 : candidates[row.playerIndex].value), 0);
    const oracle = (slot: number, used: Set<number>): number => slot === positions.length ? 0 : Math.max(0 + oracle(slot + 1, used),
      ...candidates.flatMap((candidate, index) => !used.has(index) && candidate.positions.includes(positions[slot])
        ? [candidate.value + oracle(slot + 1, new Set([...used, index]))] : []));
    expect(actual).toBe(oracle(0, new Set()));
    expect(chosen.some(row => row.playerIndex === null)).toBe(true);
  });
});

function query(table: string, result: unknown, live = vi.fn()) {
  return interceptProjectionQuery("from", [table], () => {
    live();
    const builder: any = {
      select: () => builder, eq: () => builder, upsert: () => builder,
      then: (resolve: any) => Promise.resolve(result).then(resolve),
    };
    return builder;
  });
}

describe("Starter Board season-opening priors", () => {
  const prior: SeasonBootstrap = { previous: { GOALS: 0.5, ASSISTS: 0.7, PP_GOALS: 0.1, PP_POINTS: 0.3, SHOTS_ON_GOAL: 3 },
    currentSeasonGames: 0, historyGames: 20, limitations: [] };
  it("averages history while keeping missing categories missing", () => {
    expect(averageBootstrapStats([{ GOALS: 0.4, HITS: null }, { GOALS: 0.8, HITS: 2 }]))
      .toEqual({ GOALS: expect.closeTo(0.6), HITS: 2 });
  });
  it("takes the last N previous-season regular appearances across trades, excluding future games and nonappearances", () => {
    const row = (id: number, date: string, seasonId: number, goals: number, extra: any = {}) => ({
      goals, assists: 1, toi: "20:00", powerPlayToi: "02:00", ...extra,
      games: { id, date, seasonId, type: 2, ...extra.games } });
    const result = buildSeasonHistory([
      row(1, "2026-04-10", 20252026, 10, { teamId: 1 }),
      row(2, "2026-04-11", 20252026, 1, { teamId: 2 }),
      row(3, "2026-04-12", 20252026, 3, { teamId: 2 }),
      row(4, "2026-04-13", 20252026, 100, { games: { type: 3 } }),
      row(5, "2026-10-01", 20262027, 1), row(6, "2026-10-02", 20262027, 100),
      row(7, "2026-10-01", 20262027, 0, { toi: "00:00" }),
    ], 20262027, "2026-10-02", "skater", 2);
    expect(result).toMatchObject({ historyGames: 2, currentSeasonGames: 1, previous: { GOALS: 2, PP_TOI: 2 } });
    const goalies = buildSeasonHistory([
      { ...row(8, "2026-04-10", 20252026, 0), saveShotsAgainst: "28/30", goalsAgainst: 2, toi: "60:00" },
      { ...row(9, "2026-04-11", 20252026, 0), saveShotsAgainst: "0/0", goalsAgainst: 0, toi: "00:00" },
    ], 20262027, "2026-10-02", "goalie");
    expect(goalies).toMatchObject({ historyGames: 1, previous: { SAVES_GOALIE: 28, GOALS_AGAINST_GOALIE: 2, SHOTS_AGAINST_GOALIE: 30 } });
  });
  it("fades the NHL-history prior with observed appearances, never blending a fantasy projection", () => {
    const organic = { GOALS: 0.4 };
    // Game one: only the history prior carries weight (its Release C share, 0.4 × (1 − progress)).
    expect(blendSeasonBootstrap(organic, prior).stats.GOALS).toBeCloseTo(0.5);
    expect(blendSeasonBootstrap(organic, prior).disclosure).toMatchObject({ fantasyWeight: 0, historyWeight: 0.4, sourceIds: [] });
    // Ten games: organic 0.5, history 0.2 → (0.4 × 0.5 + 0.5 × 0.2) / 0.7.
    expect(blendSeasonBootstrap(organic, { ...prior, currentSeasonGames: 10 }).stats.GOALS).toBeCloseTo(0.3 / 0.7);
    const settled = blendSeasonBootstrap(organic, { ...prior, currentSeasonGames: 20 });
    expect(settled.stats.GOALS).toBe(0.4);
    expect(settled.disclosure).toMatchObject({ fantasyWeight: 0, historyWeight: 0, validation: "unvalidated" });
    expect(blendSeasonBootstrap(organic, { ...prior, previous: {}, historyGames: 0 }).stats.GOALS).toBe(0.4);
  });
  it("keeps opponent context and current PP removal effective while preserving skater category accounting", () => {
    const organic = { goalsEs: 0.3, goalsPp: 0.1, assistsEs: 0.5, assistsPp: 0.1, shotsEs: 2, shotsPp: 1, hits: 1, blocks: 1 };
    const normal = bootstrapSkaterLine(organic, prior, { goals: 1, assists: 1, shots: 1, ppUsage: 1 });
    const removed = bootstrapSkaterLine({ ...organic, goalsPp: 0, assistsPp: 0, shotsPp: 0 }, prior,
      { goals: 1, assists: 1, shots: 1, ppUsage: 0 });
    const opponent = bootstrapSkaterLine(organic, prior, { goals: 0.9, assists: 0.9, shots: 0.9, ppUsage: 1 });
    expect(normal.goalsEs + normal.goalsPp).toBeCloseTo(0.5);
    expect(removed.goalsPp + removed.assistsPp).toBe(0);
    expect(removed.goalsEs).toBeLessThan(normal.goalsEs + normal.goalsPp);
    expect(opponent.goalsEs + opponent.goalsPp).toBeLessThan(normal.goalsEs + normal.goalsPp);
    expect(normal.goalsPp + normal.assistsPp).toBeLessThanOrEqual(normal.goalsEs + normal.goalsPp + normal.assistsEs + normal.assistsPp);
  });
  it("integrates goalie starting probability once from the history-only performance prior", () => {
    const history = { SAVES_GOALIE: 28, GOALS_AGAINST_GOALIE: 2, SHOTS_AGAINST_GOALIE: 30 };
    const blended = blendSeasonBootstrap({}, { ...prior, previous: history });
    const board = boardGoalieForecast({ startingProbability: 0.5, conditional: blended.stats, seasonBootstrap: blended.disclosure })!;
    expect(board.expected).toMatchObject({ SAVES_GOALIE: expect.closeTo(14), GOALS_AGAINST_GOALIE: expect.closeTo(1),
      SHOTS_AGAINST_GOALIE: expect.closeTo(15) });
    expect(board.seasonBootstrap?.fantasyWeight).toBe(0);
    const lowVolume = bootstrapGoalieLine({ SHOTS_AGAINST_GOALIE: 20 }, { ...prior, previous: history });
    const highVolume = bootstrapGoalieLine({ SHOTS_AGAINST_GOALIE: 40 }, { ...prior, previous: history });
    expect(highVolume.stats.SAVES_GOALIE).toBeCloseTo(lowVolume.stats.SAVES_GOALIE! * 2);
    expect(highVolume.stats.SAVES_GOALIE! + highVolume.stats.GOALS_AGAINST_GOALIE!).toBe(40);
  });
});

describe("Starter Board reproducible inputs", () => {
  it("captures and replays through the browser-safe shared-client bridge", async () => {
    const live = vi.fn(() => Promise.resolve({ data: [{ goals: 1 }], error: null }));
    const calculate = () => interceptSharedQuery("from", ["rates"], live);
    const captured = await captureProjectionInputs(calculate);
    expect(captured.reads).toHaveLength(1);
    expect((await replayProjectionInputs(captured.reads, calculate)).result).toEqual(captured.result);
    expect(live).toHaveBeenCalledOnce();
    expect(calculate()).toBeUndefined();
  });
  it("captures read-only reconstructions without constructing writes and refuses opaque RPCs", async () => {
    const liveRead = vi.fn(), liveWrite = vi.fn(), liveRpc = vi.fn();
    const capture = await captureProjectionInputs(async () => {
      await query("rates", { data: [{ goals: 1 }], error: null }, liveRead).select("goals");
      await query("forge_player_projections", {}, liveWrite).upsert({ player_id: 1 });
      await expect(interceptProjectionQuery("rpc", ["possibly_mutating", {}], liveRpc)).rejects.toThrow("RPC is not allowed");
    }, { suppressWrites: true });
    expect(liveRead).toHaveBeenCalledOnce();
    expect(liveWrite).not.toHaveBeenCalled();
    expect(liveRpc).not.toHaveBeenCalled();
    expect(capture.reads).toHaveLength(1);
    expect(capture.writes).toHaveLength(1);
  });
  it("records controlled news in replay inputs and never permits it in a writing capture", async () => {
    const live = vi.fn();
    const rows = [{ id: "controlled", game_id: 7 }];
    const calculate = () => query("player_forecast_lineup_snapshots", { data: [], error: null }, live).select("*");
    await expect(captureProjectionInputs(calculate, { controlledNewsReads: { player_forecast_lineup_snapshots: rows } }))
      .rejects.toThrow("read-only reconstruction");
    const captured = await captureProjectionInputs(calculate, { suppressWrites: true,
      controlledNewsReads: { player_forecast_lineup_snapshots: rows } });
    expect(captured.result).toEqual({ data: rows, error: null });
    expect((await replayProjectionInputs(captured.reads, calculate)).result).toEqual(captured.result);
    expect(live).not.toHaveBeenCalled();
  });
  it("replays calculations from captured reads without constructing a DB client or writing", async () => {
    const live = vi.fn();
    const calculate = async () => {
      const { data } = await query("rates", { data: [{ goals: 0.4 }], error: null }, live).select("goals").eq("player_id", 7);
      const output = { player_id: 7, goals: data[0].goals * 3 };
      await query("forge_player_projections", { error: null }, live).upsert(output);
      return output;
    };
    const captured = await captureProjectionInputs(calculate);
    expect(captured.reads).toHaveLength(1);
    expect(live).toHaveBeenCalledTimes(2);
    live.mockClear();
    const replayed = await replayProjectionInputs(captured.reads, calculate);
    expect(replayed.result).toEqual(captured.result);
    expect(projectionWritesHash(replayed.writes)).toBe(projectionWritesHash(captured.writes));
    expect(live).not.toHaveBeenCalled();
  });

  it("rejects unseen and unused reads instead of falling back to current data", async () => {
    const captured = await captureProjectionInputs(() => query("rates", { data: [], error: null }).select("goals"));
    await expect(replayProjectionInputs(captured.reads, () => query("rates", {}).select("shots"))).rejects.toThrow("Unrecorded");
    await expect(replayProjectionInputs(captured.reads, async () => null)).rejects.toThrow("every captured input");
  });

  it("isolates simultaneous capture scopes and records a read only once", async () => {
    const results = await Promise.all([1, 2].map((id) => captureProjectionInputs(async () => {
      const builder = query("rates", { data: [id], error: null }).select("goals");
      await builder;
      await builder;
    })));
    expect(results.map((result) => result.reads.length)).toEqual([1, 1]);
    expect(results.map((result) => (result.reads[0].result as any).data)).toEqual([[1], [2]]);
    expect(interceptProjectionQuery("from", ["rates"], () => null)).toBeUndefined();
  });

  it("preserves error responses and detects changed outputs", async () => {
    const result = { data: null, error: { message: "source missing" } };
    const capture = await captureProjectionInputs(() => query("rates", result).select("goals"));
    const replay = await replayProjectionInputs(capture.reads, () => query("rates", {}).select("goals"));
    expect(replay.result).toEqual(result);
    expect(projectionInputHash({ a: 1, b: 2 })).toBe(projectionInputHash({ b: 2, a: 1 }));
    expect(projectionInputHash({ a: 1 })).not.toBe(projectionInputHash({ a: 2 }));
  });

  it("freezes goalie inputs with game and team identities from the actual queries", async () => {
    const capture = await captureProjectionInputs(async () => {
      await query("goalie_start_projections", { data: [{ player_id: 7, start_probability: 0.7 }], error: null })
        .select("player_id,start_probability").eq("game_id", 100).eq("team_id", 8);
    });
    expect(capturedGoalieStarts(capture.reads)).toEqual([{ player_id: 7, start_probability: 0.7, game_id: 100, team_id: 8 }]);
  });
});

const cutoff = "2026-10-01T12:00:00Z";
const lineup = (overrides: Partial<BoardLineupEvidence> = {}): BoardLineupEvidence => ({
  id: "ev", game_id: 1, team_id: 10, source_key: "reporter-a", accepted: true,
  observed_at: "2026-10-01T11:00:00Z", available_at: "2026-10-01T11:01:00Z",
  parser_version: "line-source-v2", player_forecast_lineup_assignments: [
    { player_id: 7, unit_type: "forward_line", unit_number: 3, assignment_status: "observed" },
  ], ...overrides,
});
const resolve = (lineups: BoardLineupEvidence[]) => resolveDailyBoardEvidence({ cutoff, lineups, goalies: [], conflicts: [] });

describe("complete daily-board evidence reads", () => {
  const tables = () => ({
    player_forecast_lineup_snapshots: [lineup({ created_at: "2026-10-01T11:01:00Z" })],
    player_forecast_lineup_assignments: ["a", "b"].map((id, index) => ({ id, snapshot_id: "ev", player_id: 7,
      unit_type: "injury", unit_number: null, assignment_status: index ? "ruled_out" : "confirmed", created_at: "2026-10-01T11:01:00Z" })),
    player_forecast_goalie_start_observations: [8, 9].map(player => ({ id: `goalie-${player}`, game_id: 1, team_id: 10,
      player_id: player, source_key: `reporter-${player}`, accepted: true, observation_status: "confirmed",
      observed_at: "2026-10-01T11:00:00Z", available_at: "2026-10-01T11:01:00Z", created_at: "2026-10-01T11:01:00Z" })),
    player_forecast_observation_conflicts: ["a", "b"].map((id, index) => ({ id, game_id: 1, team_id: 10,
      player_id: 7, conflict_key: "injury", conflict_version: index + 1, conflict_type: "lineup",
      detected_at: "2026-10-01T11:02:00Z", created_at: "2026-10-01T11:02:00Z" })),
    player_forecast_conflict_resolutions: ["a", "b", "future"].map((id, index) => ({ id, conflict_id: "b",
      action: index === 1 ? "accept_mixture" : "select_observation", selected_observation_id: "ev",
      resolved_at: index === 2 ? "2026-10-01T13:00:00Z" : `2026-10-01T11:0${index + 3}:00Z`,
      created_at: index === 2 ? "2026-10-01T13:00:00Z" : `2026-10-01T11:0${index + 3}:00Z` })),
  });
  function database(options: { failure?: string; table?: string; createdAt?: string } = {}) {
    const source = tables();
    if (options.table && options.createdAt !== undefined) {
      for (const row of source[options.table as keyof typeof source]) row.created_at = options.createdAt;
    }
    const reads: Array<{ table: string; offset: number }> = [];
    const live = vi.fn((table: keyof typeof source) => {
      let selected: any[] = source[table], offset = 0;
      const query: any = {
        select: (_: string, config: unknown) => { expect(config).toEqual({ count: "exact" }); return query; },
        in: (key: string, values: unknown[]) => { selected = selected.filter(row => values.includes(row[key])); return query; },
        eq: (key: string, value: unknown) => { selected = selected.filter(row => row[key] === value); return query; },
        lte: (key: string, value: string) => { selected = selected.filter(row => Date.parse(row[key]) <= Date.parse(value)); return query; },
        order: (key: string) => { expect(key).toBe("id"); selected = [...selected].sort((a, b) => a.id.localeCompare(b.id)); return query; },
        range: (from: number) => { offset = from; return query; },
        then: (resolve: (value: unknown) => void) => {
          reads.push({ table, offset });
          const failure = options.table === table ? options.failure : undefined;
          const count = failure === "missing_count" ? null : failure === "overflow" ? 20001
            : selected.length + (failure === "count_drift" && offset ? 1 : 0);
          resolve({ count, error: failure === "late_error" && offset ? { message: "failed" } : null,
            data: failure === "null_data" ? null : failure === "no_progress" && offset ? []
              : selected.slice(failure === "duplicate" ? 0 : offset, (failure === "duplicate" ? 0 : offset) + 1) });
        },
      };
      return query;
    });
    const db: any = { from: (table: keyof typeof source) => interceptSharedQuery("from", [table], () => live(table)) ?? live(table) };
    return { db, reads, live };
  }
  it("reads capped parent and child pages without losing opposing evidence and replays exactly", async () => {
    const { db, reads, live } = database();
    const work = () => loadDailyBoardEvidence([1, 1], cutoff, db);
    const captured = await captureProjectionInputs(work);
    expect(captured.result.assertions).toEqual([]);
    expect(captured.result.conflicts.map(row => row.dimension).sort()).toEqual(["availability", "goalie"]);
    for (const table of ["player_forecast_lineup_assignments", "player_forecast_goalie_start_observations",
      "player_forecast_observation_conflicts", "player_forecast_conflict_resolutions"]) {
      expect(reads.filter(row => row.table === table).map(row => row.offset)).toEqual([0, 1]);
    }
    const calls = live.mock.calls.length;
    expect((await replayProjectionInputs(captured.reads, work)).result).toEqual(captured.result);
    expect(live).toHaveBeenCalledTimes(calls);
  });
  it.each(["missing_count", "null_data", "count_drift", "late_error", "duplicate", "no_progress", "overflow"])(
    "rejects %s in either parent or child evidence", async failure => {
      for (const table of ["player_forecast_goalie_start_observations", "player_forecast_lineup_assignments", "player_forecast_conflict_resolutions"]) {
        await expect(loadDailyBoardEvidence([1], cutoff, database({ failure, table }).db)).rejects.toThrow(/daily evidence/);
      }
    });
  it("keeps a future conflict resolution out of a controlled replay without live reads", async () => {
    const controlled = tables();
    controlled.player_forecast_conflict_resolutions = controlled.player_forecast_conflict_resolutions.filter(row => row.id === "future");
    const { db, live } = database();
    const work = () => loadDailyBoardEvidence([1], cutoff, db);
    const captured = await captureProjectionInputs(work, { suppressWrites: true, controlledNewsReads: controlled });
    expect(captured.result.assertions).toEqual([]);
    expect(captured.result.conflicts).toHaveLength(2);
    expect((await replayProjectionInputs(captured.reads, work)).result).toEqual(captured.result);
    expect(live).not.toHaveBeenCalled();
  });
  it("rejects invalid scope and skips all reads for an empty scope", async () => {
    const { db, live } = database();
    await expect(loadDailyBoardEvidence([NaN], cutoff, db)).rejects.toThrow("scope");
    await expect(loadDailyBoardEvidence([1], "invalid", db)).rejects.toThrow("scope");
    expect(await loadDailyBoardEvidence([], cutoff, db)).toEqual({ assertions: [], conflicts: [] });
    expect(live).not.toHaveBeenCalled();
  });
  it.each(["player_forecast_lineup_snapshots", "player_forecast_lineup_assignments", "player_forecast_conflict_resolutions"])(
    "checks microsecond receipt boundaries independently of query filtering for %s", async table => {
      // The fixture's Date.parse filter deliberately loses sub-millisecond precision.
      const preciseCutoff = "2026-10-01T12:00:00.000001Z";
      await expect(loadDailyBoardEvidence([1], preciseCutoff, database({ table, createdAt: preciseCutoff }).db)).resolves.toBeDefined();
      await expect(loadDailyBoardEvidence([1], preciseCutoff, database({ table, createdAt: "2026-10-01T12:00:00.000002Z" }).db))
        .rejects.toThrow("Invalid daily evidence receipt");
    });
});

describe("Starter Board same-day overlay", () => {
  const preciseCutoff = "2026-10-01T12:00:00.000001Z";
  const boundaryCases = [
    ["before", "2026-10-01T12:00:00.000000Z", true],
    ["equal", preciseCutoff, true],
    ["offset equal", "2026-10-01T08:00:00.000001-04:00", true],
    ["after", "2026-10-01T12:00:00.000002Z", false],
    ["invalid", "invalid", false],
  ] as const;
  const preciseResolve = (lineups: BoardLineupEvidence[], conflicts: BoardConflict[] = []) =>
    resolveDailyBoardEvidence({ cutoff: preciseCutoff, lineups, goalies: [], conflicts });
  const conflict = (overrides: Partial<BoardConflict> = {}): BoardConflict => ({
    id: "conflict", game_id: 1, team_id: 10, player_id: 7, conflict_type: "lineup",
    detected_at: "2026-10-01T11:30:00Z", player_forecast_conflict_resolutions: [], ...overrides,
  });
  it.each(["observed_at", "available_at", "created_at"] as const)("preserves microseconds in %s eligibility", field => {
    for (const [label, value, allowed] of boundaryCases) {
      expect(preciseResolve([lineup({ [field]: value })]).assertions, label).toHaveLength(allowed ? 1 : 0);
    }
  });
  it.each(boundaryCases)("expires evidence at the exact cutoff: %s", (_label, value, _allowed) => {
    expect(preciseResolve([lineup({ expires_at: value })]).assertions).toHaveLength(value === "2026-10-01T12:00:00.000002Z" ? 1 : 0);
  });
  it("rejects malformed precision or timezone and preserves absent optional timestamps", () => {
    for (const value of ["2026-10-01T12:00:00.0000001Z", "2026-10-01T12:00:00", "invalid"]) {
      expect(() => resolveDailyBoardEvidence({ cutoff: value, lineups: [], goalies: [], conflicts: [] })).toThrow("cutoff");
    }
    expect(preciseResolve([lineup()]).assertions).toHaveLength(1);
    expect(preciseResolve([lineup({ expires_at: "" })]).assertions).toEqual([]);
  });
  it.each(boundaryCases)("only cutoff-known child receipts can establish participation: %s", (_label, created_at, allowed) => {
    const evidence = preciseResolve([lineup({ player_forecast_lineup_assignments: [
      { player_id: 7, unit_type: "forward_line", unit_number: 1, assignment_status: "confirmed", created_at },
    ] })]);
    const participation = skaterParticipationFromEvidence(evidence, { gameId: 1, teamId: 10, playerId: 7 });
    expect(participation?.probability ?? null).toBe(allowed ? 1 : null);
  });
  it("orders reporter corrections within one millisecond before using the identity tie breaker", () => {
    const older = lineup({ id: "z-older", observed_at: "2026-10-01T11:30:00.000001Z" });
    const newer = lineup({ id: "a-newer", observed_at: "2026-10-01T11:30:00.000002Z",
      player_forecast_lineup_assignments: [{ player_id: 7, unit_type: "forward_line", unit_number: 1, assignment_status: "observed" }] });
    for (const rows of [[older, newer], [newer, older]]) {
      expect(preciseResolve(rows).assertions[0]).toMatchObject({ evidenceId: "a-newer", value: "L1" });
    }
    expect(preciseResolve([older, { ...newer, observed_at: older.observed_at }]).assertions[0].evidenceId).toBe("z-older");
  });
  it("orders equally confirmed independent reporters at microsecond precision", () => {
    const older = lineup({ id: "z-older", observed_at: "2026-10-01T11:30:00.000001Z" });
    const newer = lineup({ id: "a-newer", source_key: "reporter-b", observed_at: "2026-10-01T11:30:00.000002Z" });
    for (const rows of [[older, newer], [newer, older]]) expect(preciseResolve(rows).assertions[0].evidenceId).toBe("a-newer");
  });
  it.each(["detected_at", "created_at"] as const)("only cutoff-known conflict %s can block an assertion", field => {
    for (const [label, value, known] of boundaryCases) {
      const result = preciseResolve([lineup()], [conflict({ [field]: value })]);
      expect(result.assertions, label).toHaveLength(known ? 0 : 1);
      expect(result.conflicts, label).toHaveLength(known ? 1 : 0);
    }
  });
  it.each(["resolved_at", "created_at"] as const)("only cutoff-known resolution %s can dismiss a conflict", field => {
    for (const [label, value, known] of boundaryCases) {
      const result = preciseResolve([lineup()], [conflict({ player_forecast_conflict_resolutions: [
        { action: "dismiss", selected_observation_id: null, resolved_at: "2026-10-01T11:45:00Z", [field]: value },
      ] })]);
      expect(result.assertions, label).toHaveLength(known ? 1 : 0);
    }
  });
  it("uses the latest known conflict resolution even within the same millisecond", () => {
    const older = { action: "dismiss", selected_observation_id: null, resolved_at: "2026-10-01T11:45:00.000001Z" };
    const newer = { action: "accept_mixture", selected_observation_id: null, resolved_at: "2026-10-01T11:45:00.000002Z" };
    for (const resolutions of [[older, newer], [newer, older]]) {
      expect(preciseResolve([lineup()], [conflict({ player_forecast_conflict_resolutions: resolutions })]).assertions).toEqual([]);
    }
  });
  it("applies the same precise eligibility and expiry to goalie confirmation", () => {
    const goalie = { ...lineup({ expires_at: "2026-10-01T12:00:00.000002Z" }), player_id: 9, observation_status: "confirmed" };
    expect(resolveDailyBoardEvidence({ cutoff: preciseCutoff, lineups: [], goalies: [goalie], conflicts: [] }).assertions[0])
      .toMatchObject({ playerId: 9, confirmed: true });
    expect(resolveDailyBoardEvidence({ cutoff: preciseCutoff, lineups: [], goalies: [{ ...goalie, available_at: "2026-10-01T12:00:00.000002Z" }], conflicts: [] }).assertions).toEqual([]);
  });
  it("excludes future publications, late arrivals, later parsing and expired evidence", () => {
    expect(resolve([
      lineup({ observed_at: "2026-10-01T13:00:00Z" }),
      lineup({ available_at: "2026-10-01T13:00:00Z" }),
      lineup({ created_at: "2026-10-01T13:00:00Z" }),
      lineup({ expires_at: cutoff }),
    ]).assertions).toEqual([]);
  });
  it("applies a partial PP change without overwriting EV or inferring scratches", () => {
    const evidence = resolve([lineup(), lineup({ id: "pp", player_forecast_lineup_assignments: [
      { player_id: 7, unit_type: "power_play", unit_number: 1, assignment_status: "observed" },
    ] })]);
    const overlay = applyDailyBoardEvidence({ gameId: 1, evidence,
      playerAvailabilityMultiplier: new Map(), availabilityEventByPlayer: new Map(),
      roleEventByPlayer: new Map(), ppEventByPlayer: new Map(), goalieOverrideByTeamId: new Map() });
    expect(roleTagFromRosterEvent(overlay.roleEventByPlayer.get(7)!)?.esRole).toBe("L3");
    const ppRole = roleTagFromRosterEvent(overlay.ppEventByPlayer.get(7)!);
    expect(ppRole?.esRole).toBe("PP1");
    expect(overlay.playerAvailabilityMultiplier.size).toBe(0);
    const before = allocatePpToiByTeamOpportunity({ projectedByPlayer: new Map([
      [7, { toiPp: 120, roleTag: null }], [8, { toiPp: 120, roleTag: null }],
    ]), targetTeamPpSeconds: 600 });
    // The PP1 role is not a multiplier; official PP evidence moves time toward player 7.
    const roleOnly = allocatePpToiByTeamOpportunity({ projectedByPlayer: new Map([
      [7, { toiPp: 120, roleTag: ppRole }], [8, { toiPp: 120, roleTag: null }],
    ]), targetTeamPpSeconds: 600 });
    expect(roleOnly.perPlayerPpToiSeconds).toEqual(before.perPlayerPpToiSeconds);
    const after = allocatePpToiByTeamOpportunity({ projectedByPlayer: new Map([
      [7, { toiPp: 120, roleTag: ppRole, officialPpToiAvgSec: 180 }], [8, { toiPp: 120, roleTag: null, officialPpToiAvgSec: 60 }],
    ]), targetTeamPpSeconds: 600 });
    expect(after.perPlayerPpToiSeconds.get(7)!).toBeGreaterThan(before.perPlayerPpToiSeconds.get(7)!);
    expect(after.perPlayerPpToiSeconds.get(8)!).toBeLessThan(before.perPlayerPpToiSeconds.get(8)!);
  });
  it("uses reporter corrections, not late arrival order or repost counts", () => {
    const corrected = lineup({ id: "correction", observed_at: "2026-10-01T11:30:00Z",
      player_forecast_lineup_assignments: [{ player_id: 7, unit_type: "forward_line", unit_number: 1, assignment_status: "observed" }] });
    const result = resolve([corrected, lineup({ available_at: "2026-10-01T11:50:00Z" }), corrected]);
    expect(result.assertions).toHaveLength(1);
    expect(result.assertions[0].value).toBe("L1");
  });
  it("retains material conflicts and never converts legacy injury mentions into out labels", () => {
    const result = resolve([lineup(), lineup({ source_key: "reporter-b", id: "conflict",
      player_forecast_lineup_assignments: [{ player_id: 7, unit_type: "forward_line", unit_number: 1, assignment_status: "observed" }] }),
      lineup({ id: "old-injury", parser_version: "line-source-v1", player_forecast_lineup_assignments: [
        { player_id: 8, unit_type: "injury", unit_number: null, assignment_status: "ruled_out" },
      ] }),
    ]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.assertions).toHaveLength(1);
    expect(result.assertions[0].value).toBe("uncertain");
  });
  it("honors only conflict resolutions known by the cutoff", () => {
    const goalie = { ...lineup(), player_id: 9, observation_status: "confirmed" };
    const conflict = { id: "c", game_id: 1, team_id: 10, player_id: null, conflict_type: "goalie_start", detected_at: "2026-10-01T11:01:00Z",
      player_forecast_conflict_resolutions: [{ action: "select_observation", selected_observation_id: "ev", resolved_at: "2026-10-01T13:00:00Z" }] };
    const args = { cutoff, lineups: [], goalies: [goalie], conflicts: [conflict] };
    expect(resolveDailyBoardEvidence(args).assertions).toHaveLength(0);
    conflict.player_forecast_conflict_resolutions[0].resolved_at = "2026-10-01T11:59:00Z";
    expect(resolveDailyBoardEvidence(args).assertions[0].playerId).toBe(9);
    Object.assign(conflict.player_forecast_conflict_resolutions[0], { created_at: "2026-10-01T13:00:00Z" });
    expect(resolveDailyBoardEvidence(args).assertions).toHaveLength(0);
  });
});

describe("Starter Board scoring and probability accounting", () => {
  // Fictional evidence and rates; these exercise binding, not real-game readiness.
  const identity = { gameId: 1, teamId: 10, playerId: 7, horizonGames: 1, cutoffAt: "2026-10-10T12:02:00Z" };
  const assertion = (overrides: Partial<BoardAssertion> = {}): BoardAssertion => ({
    gameId: 1, teamId: 10, playerId: 7, dimension: "ev", value: "L1", evidenceId: "synthetic-lineup",
    sourceKey: "synthetic-source", sourceUrl: null, publishedAt: "2026-10-10T12:00:00Z", receivedAt: "2026-10-10T12:01:00Z", confirmed: true,
    ...overrides,
  });
  const evidence = (assertions = [assertion()], conflicts: DailyBoardEvidence["conflicts"] = []): DailyBoardEvidence => ({
    informationCutoffAt: identity.cutoffAt, assertions, conflicts,
  });
  const row = { proj_goals: null, proj_assists: null, proj_pp_points: 0.4, proj_shots: null, proj_hits: 1, proj_blocks: 0, proj_pim: null, proj_toi_minutes: 18 };
  const selection = (source: DailyBoardEvidence) => ({ production_conditioning: "conditional_playing",
    evidence_cutoff_at: source.informationCutoffAt, participation: skaterParticipationFromEvidence(source, identity),
    same_day_evidence: { assertions: source.assertions, conflicts: source.conflicts } });
  const forecast = (source: DailyBoardEvidence) => boardSkaterForecast(row, { model: { skater_selection: selection(source) } }, { ...identity, evidence: source });
  const coverage = (state = "uncertain") => ({ version: "forge-skater-coverage-v1", game_id: 1, state,
    line_conditioning: "if_plays", participation_probability: null, participation_qualified: false,
    expected_for_game: state === "confirmed_out" ? 0 : null, event_id: 42, event_type: state === "confirmed_out" ? "SCRATCH" : "DTD" });
  it.each(["uncertain", "unknown", "projected_lineup"])("preserves the L9c if-plays line with %s availability", state => {
    const result = boardSkaterForecast(row, { availability: coverage(state) }, identity);
    expect(result).toMatchObject({ conditioning: "conditional_playing", participationProbability: null,
      expected: null, legacy: null, conditional: { PP_POINTS: .4 }, availability: { gameId: 1, state } });
    expect(normalizeStartChartResponse({ date: "2026-10-10", players: [{ player_id: 7, game_id: 1, forecast: result }] }).players[0].forecast?.availability).toEqual(result.availability);
  });
  it("uses game-scoped roster exclusions as zero expected while preserving the conditional line", () => {
    const result = boardSkaterForecast(row, { availability: coverage("confirmed_out") }, identity);
    expect(result.conditioning).toBe("unconditional");
    expect(Object.values(result.expected!)).toEqual(Object.keys(result.expected!).map(() => 0));
    expect(result.conditional?.PP_POINTS).toBe(.4);
    expect(result.participationProbability).toBeNull();
    for (const invalid of [{ ...coverage("confirmed_out"), game_id: 2 }, { ...coverage("confirmed_out"), event_id: null }]) {
      expect(boardSkaterForecast(row, { availability: invalid }, identity).expected).toBeNull();
    }
    const source = evidence();
    const superseding = boardSkaterForecast(row, { availability: coverage("confirmed_out"), model: { skater_selection: selection(source) } }, { ...identity, evidence: source });
    expect(superseding.expected?.PP_POINTS).toBe(.4);
    expect(superseding.availability).toBeUndefined();
    const unboundNews = boardSkaterForecast(row, { availability: coverage("confirmed_out") }, { ...identity, evidence: source });
    expect(unboundNews.expected).toBeNull();
    expect(unboundNews.availability?.state).toBe("unknown");
  });
  it("integrates scoped confirmed appearance once and retains unsupported full-strength heads", () => {
    expect(forecast(evidence())).toMatchObject({ conditioning: "unconditional", participationProbability: 1,
      expected: { GOALS: null, ASSISTS: null, SHOTS_ON_GOAL: null, PP_POINTS: 0.4 }, conditional: { PP_POINTS: 0.4 } });
    const out = evidence([assertion({ dimension: "availability", value: "out" })]);
    expect(forecast(out)).toMatchObject({ participationProbability: 0, expected: { PP_POINTS: 0, GOALS: null }, conditional: { PP_POINTS: 0.4 } });
    expect(forecast(evidence([assertion({ dimension: "pp", value: "PP1" })])).expected).toBeNull();
    expect(forecast(evidence([assertion({ confirmed: false })])).expected).toBeNull();
    expect(forecast(evidence([assertion(), assertion({ dimension: "availability", value: "out" })])).expected).toBeNull();
    expect(forecast(evidence([assertion()], [{ ...identity, dimension: "ev", evidenceIds: ["conflict"] }])).expected).toBeNull();
    expect(forecast(evidence([assertion()], [{ ...identity, dimension: "pp", evidenceIds: ["conflict"] }])).expected?.PP_POINTS).toBe(0.4);
  });
  it.each(["player", "team", "game", "horizon", "erased", "scalar", "ids", "cutoff", "publication", "receipt", "source", "conflict", "reverse-chronology", "malformed-conflict", "row-identity"])
  ("rejects a copied or unsupported participation claim: %s", attack => {
    const source = evidence();
    const stored: any = selection(structuredClone(source));
    const context = { ...identity, evidence: source };
    if (attack === "player") context.playerId++;
    if (attack === "team") context.teamId++;
    if (attack === "game") context.gameId++;
    if (attack === "horizon") context.horizonGames = 2;
    if (attack === "erased") stored.same_day_evidence.assertions = [];
    if (attack === "scalar") stored.participation.probability = 0;
    if (attack === "ids") stored.participation.evidenceIds = ["different"];
    if (attack === "cutoff") stored.evidence_cutoff_at = "2026-10-10T12:01:59Z";
    if (attack === "publication") source.assertions[0].publishedAt = stored.same_day_evidence.assertions[0].publishedAt = "2026-10-10T12:02:00.000001Z";
    if (attack === "receipt") source.assertions[0].receivedAt = stored.same_day_evidence.assertions[0].receivedAt = "2026-10-10T08:02:00.000001-04:00";
    if (attack === "source") source.assertions[0].evidenceId = "different-record";
    if (attack === "conflict") source.conflicts.push({ gameId: 1, teamId: 10, playerId: null, dimension: "availability", evidenceIds: ["conflict"] });
    if (attack === "reverse-chronology") source.assertions[0].publishedAt = stored.same_day_evidence.assertions[0].publishedAt = "2026-10-10T12:01:30Z";
    if (attack === "malformed-conflict") (source.conflicts as any[]).push({ ...identity, dimension: "unknown", evidenceIds: ["conflict"] });
    const inputRow = attack === "row-identity" ? { ...row, player_id: 8 } : row;
    const actual = boardSkaterForecast(inputRow, { model: { skater_selection: stored } }, context);
    expect(actual.participationProbability).toBeNull();
    expect(actual.expected).toBeNull();
    expect(actual.conditional?.PP_POINTS).toBe(0.4);
  });
  it("requires evidence for explicit exclusions and explicit authoritative contexts", () => {
    expect(boardSkaterForecast(row, { model: { skater_selection: { production_conditioning: "explicit_out" } } }).expected).toBeNull();
    const source = evidence([assertion({ dimension: "availability", value: "out" })]);
    const stored = { ...selection(source), production_conditioning: "explicit_out" };
    expect(boardSkaterForecast(row, { model: { skater_selection: stored } }, { ...identity, evidence: source }).expected?.PP_POINTS).toBe(0);
    expect(boardSkaterForecast(row, { model: { skater_selection: stored } }, { ...identity, evidence: undefined }).expected).toBeNull();
    expect(boardSkaterForecast(row, { model: { skater_selection: { ...stored, evidence_cutoff_at: null } } }, identity).expected).toBeNull();
  });
  it("binds goalie confirmation independently of the numerical start probability", () => {
    const source = evidence([assertion({ dimension: "goalie", value: "confirmed" })]);
    const candidate = { playerId: 7, startingProbability: 0.8, probabilityStatus: "confirmed_evidence", conditional: { SAVES_GOALIE: 30 } };
    expect(boardGoalieForecast(candidate)).toMatchObject({ probabilityStatus: "uncalibrated_model", expected: { SAVES_GOALIE: 24 } });
    expect(boardGoalieForecast(candidate, { ...identity, evidence: source })).toMatchObject({ probabilityStatus: "confirmed_evidence", participationProbability: 0.8,
      expected: { SAVES_GOALIE: 24 } });
    for (const context of [{ ...identity, playerId: 8, evidence: source }, { ...identity, teamId: 11, evidence: source },
      { ...identity, gameId: 2, evidence: source }, { ...identity, horizonGames: 2, evidence: source },
      { ...identity, cutoffAt: "2026-10-10T12:00:00Z", evidence: source }, { ...identity, evidence: undefined },
      { ...identity, evidence: evidence(source.assertions, [{ gameId: 1, teamId: 10, playerId: null, dimension: "goalie", evidenceIds: ["conflict"] }]) }]) {
      expect(boardGoalieForecast(candidate, context)?.probabilityStatus).toBe("uncalibrated_model");
    }
    expect(boardGoalieForecast(candidate, { ...identity, evidence: evidence([source.assertions[0], assertion({ playerId: 8, dimension: "goalie", value: "confirmed" })]) })?.probabilityStatus).toBe("uncalibrated_model");
    expect(boardGoalieForecast({ ...candidate, gameId: 2 }, { ...identity, evidence: source })?.probabilityStatus).toBe("uncalibrated_model");
    expect(boardGoalieForecast({ ...candidate, startingProbability: 1 })?.probabilityStatus).toBe("uncalibrated_model");
    expect(boardGoalieForecast({ ...candidate, startingProbability: NaN })).toBeNull();
    expect(boardGoalieForecast(candidate, { ...identity, evidence: { ...source, assertions: [null] } as any })?.probabilityStatus).toBe("uncalibrated_model");
  });
  it("matches hand-calculated default and custom scoring, and propagates missing values", () => {
    const profile = parseBoardScoringRequest({}).profile;
    const stats = { GOALS: 1, ASSISTS: 2, PP_POINTS: 1, SHOTS_ON_GOAL: 5, HITS: 2, BLOCKED_SHOTS: 4 };
    expect(scoreBoardStats(stats, profile.skater).points).toBe(10.4);
    expect(scoreBoardStats(stats, { GOALS: 6, HITS: -0.5 }).points).toBe(5);
    expect(scoreBoardStats({ GOALS: null }, { GOALS: 3 })).toEqual({ points: null, missingCategories: ["GOALS"] });
    expect(scoreBoardStats({ GOALS: null }, { GOALS: 0 }).points).toBe(0);
    expect(() => parseBoardScoringRequest({ profile: { skater: { FACEOFFS_WON: 1 } } })).toThrow("Unsupported");
    expect(() => parseBoardScoringRequest({ profile: { goalie: { SAVES_GOALIE: Infinity } } })).toThrow("Invalid");
  });
  it("leaves missing participation unknown and weights each goalie category once", () => {
    expect(integrateBoardParticipation({ GOALS: 1 }, null)).toBeNull();
    expect(integrateBoardParticipation({ GOALS: 1 }, 0)).toEqual({ GOALS: 0 });
    const forecast = boardGoalieForecast({ startingProbability: 0.5,
      conditional: { SHOTS_AGAINST_GOALIE: 30, SAVES_GOALIE: 27, GOALS_AGAINST_GOALIE: 3, WINS_GOALIE: 0.6, SHUTOUTS_GOALIE: 0.1 } })!;
    expect(forecast.expected).toMatchObject({ SHOTS_AGAINST_GOALIE: 15, SAVES_GOALIE: 13.5, GOALS_AGAINST_GOALIE: 1.5, WINS_GOALIE: 0.3, SHUTOUTS_GOALIE: 0.05 });
    expect(forecast.expected!.SAVES_GOALIE! + forecast.expected!.GOALS_AGAINST_GOALIE!).toBe(forecast.expected!.SHOTS_AGAINST_GOALIE);
    expect(scoreBoardStats(forecast.expected, parseBoardScoringRequest({}).profile.goalie).points).toBe(2.55);
    expect(forecast.nonStartAssumption).toBe("zero_relief_minutes");
  });
  it("allows fantasy order to differ from starting probability and re-scores without changing forecasts", () => {
    const candidate = (player_id: number, probability: number, saves: number) => ({ player_id, positions: ["G"],
      start_probability: probability, forecast: boardGoalieForecast({ startingProbability: probability,
        conditional: { SHOTS_AGAINST_GOALIE: saves + 2, SAVES_GOALIE: saves, GOALS_AGAINST_GOALIE: 2, WINS_GOALIE: 0.5, SHUTOUTS_GOALIE: 0.1 } }) });
    const payload = { players: [candidate(1, 0.8, 15), candidate(2, 0.6, 35)] };
    const original = JSON.stringify(payload);
    const points = scoreStarterBoardPayload(payload, parseBoardScoringRequest({}));
    expect(points.players[1].position_ranks.G).toBe(1);
    expect(scoreStarterBoardPayload(payload, parseBoardScoringRequest({ goalieSort: "start_probability" })).players[0].position_ranks.G).toBe(1);
    expect(JSON.stringify(payload)).toBe(original);
    const ga = scoreStarterBoardPayload(payload, parseBoardScoringRequest({ mode: "categories", category: "GOALS_AGAINST_GOALIE" }));
    expect(ga.players[1].position_ranks.G).toBe(1);
  });
  it("re-scores comparable revisions and preserves a validated public profile", () => {
    const candidate = (saves: number) => boardGoalieForecast({ startingProbability: 0.5,
      conditional: { SAVES_GOALIE: saves, GOALS_AGAINST_GOALIE: 2, SHOTS_AGAINST_GOALIE: saves + 2, WINS_GOALIE: 0.5, SHUTOUTS_GOALIE: 0.1 } })!;
    const forecast = candidate(30);
    attachPreviousBoardForecast(forecast, candidate(20), "previous-revision");
    const request = parseBoardScoringRequest({ profile: { goalie: { SAVES_GOALIE: 2 } } });
    const result = scoreStarterBoardPayload({ players: [{ player_id: 1, positions: ["G"], forecast }] }, request);
    expect(result.players[0].boardScore.change).toBe(10);
    const normalized = normalizeStartChartResponse({ ...result, dateUsed: "2026-10-01", scoringProfile: { ...result.scoringProfile, privateToken: "secret" } });
    expect(normalized.scoringProfile).toEqual(result.scoringProfile);
    expect(JSON.stringify(normalized)).not.toContain("secret");
  });
});

describe("Starter Board dispatch budget", () => {
  it("separates private capture and compute from public serving and challengers", () => {
    expect(starterBoardFlags({ STARTER_BOARD_CAPTURE_ENABLED: "true" })).toEqual({ capture: true, compute: false, serving: false, challenger: false, scheduler: false });
    expect(starterBoardFlags({ START_CHART_GAME_REVISIONS: "true", STARTER_BOARD_SERVING_ENABLED: "false" })).toMatchObject({ capture: true, compute: true, serving: false, challenger: false });
  });
  it("dispatches all 16 leased games without waiting for serial batches", async () => {
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    const jobs = Array.from({ length: 16 }, (_, i) => ({ game_id: i + 1, claimed_version: 1, first_accepted_at: new Date().toISOString() }));
    const rpc = vi.fn().mockResolvedValue({ data: jobs, error: null });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const request = vi.fn(async () => { await gate; return { ok: true, status: 200 } as Response; });
    try {
      const pending = dispatchStarterBoardJobs({ rpc } as any, "https://board.example", "test-secret", request);
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(16));
      expect(rpc).toHaveBeenCalledWith("claim_starter_board_jobs", expect.objectContaining({ p_limit: 16 }));
      release();
      expect(await pending).toMatchObject({ dispatched: 16, failed: 0 });
    } finally { release(); vi.unstubAllEnvs(); }
  });
  it("claims only the configured canary and refuses an out-of-scope worker", async () => {
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", "2026020001, 2026020002");
    const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
    const from = vi.fn();
    try {
      await claimStarterBoardJobs({ rpc } as any);
      expect(rpc).toHaveBeenCalledWith("claim_starter_board_jobs", expect.objectContaining({ p_game_ids: [2026020001, 2026020002] }));
      await expect(computeStarterBoardJob({ rpc, from } as any,
        { game_id: 2026020003, claimed_version: 1, first_accepted_at: new Date().toISOString() }, "owner"))
        .rejects.toThrow("outside the Starter Board canary scope");
      expect(from).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledTimes(1);
      vi.stubEnv("STARTER_BOARD_CANARY_GAME_IDS", "");
      await expect(claimStarterBoardJobs({ rpc } as any)).rejects.toThrow("distinct positive game IDs");
      expect(rpc).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllEnvs(); }
  });
  it("requires explicit valid canary configuration instead of silently opening the slate", () => {
    expect(starterBoardCanaryGameIds({})).toBeNull();
    expect(starterBoardCanaryGameIds({ STARTER_BOARD_CANARY_GAME_IDS: "1, 2" })).toEqual([1, 2]);
    const canary = { STARTER_BOARD_CANARY_GAME_IDS: "1, 2" };
    expect(starterBoardScopeAllowed([1], canary)).toBe(true);
    expect(starterBoardScopeAllowed([1, 2], canary)).toBe(true);
    expect(starterBoardScopeAllowed([1, 3], canary)).toBe(false);
    expect(starterBoardScopeAllowed([], canary)).toBe(false);
    expect(starterBoardScopeAllowed(undefined, canary)).toBe(false);
    expect(starterBoardScopeAllowed(undefined, {})).toBe(true);
    for (const value of ["", " ", "1,", "1,1", "0", "-1", "1.5", "1e3", "9007199254740992",
      Array.from({ length: 17 }, (_, i) => i + 1).join(",")]) {
      expect(() => starterBoardCanaryGameIds({ STARTER_BOARD_CANARY_GAME_IDS: value })).toThrow("distinct positive game IDs");
    }
  });
  it("bounds game work, finishes failures and measures breaches from acceptance", async () => {
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    const run = vi.spyOn(forgeRunner, "runProjectionV2ForDate")
      .mockResolvedValueOnce({ runId: "complete", publishedGames: 1 } as any)
      .mockRejectedValueOnce(new Error("calculation failed"));
    const rpc = vi.fn().mockResolvedValue({ error: null });
    rpc.mockResolvedValueOnce({ data: [1, 2].map((game_id) => ({ game_id, first_accepted_at: new Date(Date.now() - 301_000).toISOString() })), error: null });
    const builder: any = { select: () => builder, eq: () => builder, abortSignal: () => builder,
      single: async () => ({ data: { date: "2026-10-01" }, error: null }) };
    const started = Date.now();
    try {
      const result = await drainStarterBoardQueue({ rpc, from: () => builder } as any);
      expect(result.processed).toBe(2);
      expect(result.failed).toBe(1);
      expect(result.results.every((item) => item.freshnessBreached)).toBe(true);
      expect(run.mock.calls[0][1]?.gameIds).toEqual([1]);
      expect(run.mock.calls[0][1]?.deadlineMs).toBeGreaterThanOrEqual(started + STARTER_BOARD_LATENCY.computeMs);
      expect(rpc).toHaveBeenCalledWith("finish_starter_board_job", expect.objectContaining({ p_game_id: 2, p_error: "calculation failed" }));
    } finally { run.mockRestore(); vi.unstubAllEnvs(); }
  });
  it("includes delayed game lookup in every full-slate worker's computation deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-10T20:00:00Z"));
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    const acceptedAt = Date.now();
    const jobs = Array.from({ length: 16 }, (_, index) => ({ game_id: index + 1, claimed_version: 1,
      first_accepted_at: new Date(acceptedAt).toISOString() }));
    // Exercise dispatch + worker orchestration, with deterministic I/O delays.
    // This is a scheduling contract test, not a database/browser load benchmark.
    await vi.advanceTimersByTimeAsync(STARTER_BOARD_LATENCY.coalescingMs + STARTER_BOARD_LATENCY.dispatchMs);
    const enteredAt = Date.now();
    const finished: number[] = [];
    const signals: AbortSignal[] = [];
    const rpc = vi.fn(async (name: string) => {
      if (name === "claim_starter_board_jobs") return { data: jobs, error: null };
      finished.push(Date.now());
      return { error: null };
    });
    const db: any = { rpc, from: () => {
      let id = 0;
      const query: any = { select: () => query, eq: (_key: string, value: number) => { id = value; return query; },
        abortSignal: (signal: AbortSignal) => { signals.push(signal); return query; },
        single: () => new Promise((resolve) => setTimeout(() => resolve({ data: { date: "2026-10-10" }, error: null }), (id - 1) * 900)) };
      return query;
    } };
    const run = vi.spyOn(forgeRunner, "runProjectionV2ForDate").mockImplementation(async (_date, options) => {
      await new Promise((resolve) => setTimeout(resolve, options!.deadlineMs! - Date.now()));
      return { runId: `run-${options!.gameIds![0]}`, publishedGames: 1 } as any;
    });
    const request = vi.fn(async (_url, init) => {
      const { job, owner } = JSON.parse(init!.body as string);
      const result = await computeStarterBoardJob(db, job, owner);
      return { ok: !result.error, status: result.error ? 503 : 200 } as Response;
    });
    try {
      const work = dispatchStarterBoardJobs(db, "https://board.example", "test-secret", request);
      await vi.advanceTimersByTimeAsync(STARTER_BOARD_LATENCY.computeMs);
      expect(await work).toMatchObject({ dispatched: 16, failed: 0 });
      expect(run).toHaveBeenCalledTimes(16);
      expect(run.mock.calls.every(([, options]) => options?.deadlineMs === enteredAt + STARTER_BOARD_LATENCY.computeMs)).toBe(true);
      expect(finished).toHaveLength(16);
      expect(Math.max(...finished) - acceptedAt + STARTER_BOARD_LATENCY.visibleMs).toBe(300_000);
      expect(signals.every((signal) => !signal.aborted)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { run.mockRestore(); vi.useRealTimers(); vi.unstubAllEnvs(); }
  });
  it("aborts a stalled lookup without running FORGE and records a retryable failure", async () => {
    vi.useFakeTimers();
    vi.stubEnv("START_CHART_GAME_REVISIONS", "true");
    let aborted = false;
    let signal: AbortSignal;
    const query: any = { select: () => query, eq: () => query,
      abortSignal: (value: AbortSignal) => { signal = value; return query; },
      single: () => new Promise((resolve) => signal.addEventListener("abort", () => {
        aborted = true;
        resolve({ data: null, error: new Error("Game lookup timed out") });
      })) };
    const rpc = vi.fn().mockResolvedValue({ error: null });
    const run = vi.spyOn(forgeRunner, "runProjectionV2ForDate");
    try {
      const work = computeStarterBoardJob({ from: () => query, rpc } as any,
        { game_id: 1, claimed_version: 1, first_accepted_at: new Date().toISOString() }, "owner");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await work).toMatchObject({ error: "Game lookup timed out", runId: null });
      expect(aborted).toBe(true);
      expect(run).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledWith("finish_starter_board_job", expect.objectContaining({ p_game_id: 1, p_error: "Game lookup timed out" }));
      expect(vi.getTimerCount()).toBe(0);
    } finally { run.mockRestore(); vi.useRealTimers(); vi.unstubAllEnvs(); }
  });
});

describe("Start Chart goalie start basis (W1 P0 #17)", () => {
  it("carries the legacy L10 start-share basis onto every goalie row and labels it", () => {
    const board = normalizeStartChartResponse({ date: "2026-10-15", goalieStartBasis: "l10_start_share",
      players: [{ player_id: 9, name: "G", positions: ["G"], start_probability: 0.7 }],
      games: [{ id: 1, date: "2026-10-15", homeTeamId: 1, awayTeamId: 2, homeGoalies: [{ player_id: 9, name: "G", start_probability: 0.7 }], awayGoalies: [] }] });
    expect(board.goalieStartBasis).toBe("l10_start_share");
    expect(board.players[0].start_probability_basis).toBe("l10_start_share");
    expect(board.games[0].homeGoalies[0].start_probability_basis).toBe("l10_start_share");
    expect(goalieStartLabel(board.players[0].start_probability_basis).short).toBe("L10 start share");
    expect(normalizeStartChartResponse({ date: "2026-10-15" }).goalieStartBasis).toBeUndefined();
  });
});
