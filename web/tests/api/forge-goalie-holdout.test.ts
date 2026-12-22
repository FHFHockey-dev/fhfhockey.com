// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { postgrestFixture, type FixtureRequest, type FixtureRow } from "../../__tests__/fixtures/postgrestFixture";

const state = vi.hoisted(() => ({ active: true, db: null as any }));
vi.mock("lib/supabase/server", () => ({ default: { from: (table: string) => state.db.from(table) } }));
vi.mock("lib/forge-accountability/goalieStudyHoldout", async importOriginal => {
  const actual = await importOriginal<any>();
  // `active: false` runs the routes with the filter off.
  return { ...actual, get GOALIE_STUDY_HOLD_ACTIVE() { return state.active; }, touchesGoalieStudyHold: (start: string, end: string) => state.active && actual.touchesGoalieStudyHold(start, end), get OVERALL_ACCURACY_SCOPE() { return state.active ? actual.OVERALL_ACCURACY_SCOPE : "overall"; }, excludeHeldGoalies: (query: any, columns: any) => state.active ? actual.excludeHeldGoalies(query, columns) : query };
});
import accuracy from "pages/api/v1/forge/accuracy";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StarterBoardValidation from "components/StarterBoardValidation";
import { touchesGoalieStudyHold } from "lib/forge-accountability/goalieStudyHoldout";
import { fetchHomepageAccuracyPoints } from "lib/homepagePulse";
import { buildBoardValidationDisclosure, normalizeBoardValidationDisclosure } from "lib/projections/starterBoardValidation";
import { PUBLIC_RUN_COLUMNS, publicRunRecord } from "lib/forge-accountability/publicRunRecord";
import { loadCommandCenterData } from "lib/dashboard/commandCenterData";
import { normalizeGoalieResponse } from "lib/dashboard/normalizers";
import { provenSnapshotRow } from "lib/projections/externalInputProof.fixtures";
import goalies from "pages/api/v1/forge/goalies";
import runDetail from "pages/api/v1/runs/[runId]";
import runLatest from "pages/api/v1/runs/latest";
import olderGoalies from "pages/api/v1/projections/goalies";
import scoreboard from "pages/api/v1/forge/scoreboard";

/** MADE-UP ROWS. Goalie values inside the window are the marker 7777. */
const UNAVAILABLE = "Goalie forecast accuracy metrics are temporarily unavailable during an evaluation period.", NOTICE = `${UNAVAILABLE} Skater metrics remain available.`;
const MARK = 7777, HEADS = ["goals", "assists", "pp_points", "shots", "hits", "blocks", "saves", "goals_against", "shots_against"];
const next = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
const row = (served_date: string, player_id: number, player_class: "skater" | "goalie", source: string, value: number, over: FixtureRow = {}): FixtureRow => ({ served_date, season_id: 20262027, player_id, game_id: player_id * 10, source, player_class,
  team_rest_days: 1, start_probability: player_class === "goalie" ? "0.5" : null, dressed: true, started: player_class === "goalie" ? true : null, settled_at: `${next(served_date)}T11:00:00+00:00`, scheduled_at: `${next(served_date)}T00:00:00+00:00`, forecast_basis: "unconditional",
  ...Object.fromEntries(HEADS.flatMap(head => [[`exp_${head}`, String(value)], [`act_${head}`, String(value + 1)]])), exp_win_prob: "0.5", exp_shutout_prob: "0.1", act_win: 1, act_shutout: 0, exp_fantasy_points: String(value), act_fantasy_points: String(value + 1), ...over });
const HELD = ["2026-12-15", "2027-01-10", "2027-01-31"], OPEN = ["2026-12-14", "2027-02-01"];
const ledger = [...HELD, ...OPEN].flatMap(date => [row(date, 1, "skater", "bridge_exact", 2), row(date, 1, "skater", "naive_season", 3), row(date, 2, "skater", "bridge_exact", 1),
  ...["bridge_exact", "naive_season"].map(source => row(date, HELD.includes(date) ? MARK : 9, "goalie", source, HELD.includes(date) ? MARK : 5))]);
// Saved on the day before, for a game inside the window.
ledger.push(row("2026-12-14", MARK, "goalie", "bridge_reaimed", MARK, { scheduled_at: "2026-12-16T00:00:00+00:00" }));
const universe = ledger.filter(item => item.source === "bridge_exact").map(({ served_date, season_id, player_id, game_id, player_class, dressed }) => ({ served_date, season_id, player_id, game_id, player_class, team_id: 1, dressed }));
const accuracyRows = [...HELD, ...OPEN].flatMap(date => ["overall", "skater", "goalie"].map(scope => ({ date, scope, player_count: scope === "overall" ? MARK : 200, accuracy_avg: scope === "skater" ? 0.5 : scope === "overall" ? 0.7777 : HELD.includes(date) ? 0.7777 : 0.4 })));

/** Rolling goalie error summaries on several dates. */
const calibrationRows = ["2026-12-10", "2026-12-14", "2026-12-15", "2027-01-20", "2027-02-01", "2027-02-28"].map(date => { const value = date < "2026-12-15" ? 0.2 : MARK;
  return { date, projection_date: date, scope: "goalie_calibration_summary", metrics: { probability: { starter_probability: { brier_score: value }, win_probability: { brier_score: value } }, stats: { saves: { rolling_30d: { player_count: 40, mae: value } } }, intervals: {} } }; });

/** Made-up run records with listed and unlisted fields. */
const SHA = "a".repeat(40), runId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const runs = [["2026-12-13", 1], ["2026-12-14", 2], ["2026-12-15", 3], ["2027-01-31", 4], ["2027-02-01", 5]].map(([date, n]) => ({ run_id: runId(n as number), as_of_date: date, status: "succeeded", created_at: `${date}T10:05:00+00:00`, updated_at: `${date}T10:06:00+00:00`, git_sha: SHA, notes: null,
  metrics: { games: 8, goalie_rows: 32, player_rows: 640, warnings: ["one line combination was missing"], execution_scope: { mode: "full_slate", requested_game_ids: [] }, future_grade_field: { value: MARK },
    accuracy_calibration: { [next(date as string)]: { goalie_probability_calibration: { starter_probability: { sample_count: 16, brier_score: MARK } }, goalie_launch_gates: { status: String(MARK) } } } } }));

let log: FixtureRequest[];
async function call(handler: any, query: Record<string, string>, now: string) {
  vi.setSystemTime(new Date(now));
  log = [];
  state.db = postgrestFixture({ forge_served_forecast_ledger: ledger, forge_served_forecast_universe: universe, forge_projection_accuracy_daily: accuracyRows, forge_projection_calibration_daily: calibrationRows,
    forge_runs: runs, player_forecast_source_observations: runs.map(run => provenSnapshotRow(run.run_id)), forge_goalie_projections: [], forge_player_projections: [], forge_team_projections: [], games: [], teams: [], players: [], forge_reserve_projections: [] }, log);
  const res: any = { statusCode: 200, setHeader: () => undefined, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; } };
  await handler({ method: "GET", query }, res);
  const { durationMs: _elapsed, ...body } = res.body;
  return { status: res.statusCode, body, text: JSON.stringify(body) };
}
const heldGoalie = (item: FixtureRow) => item.player_class === "goalie" && (HELD.includes(item.served_date) || item.player_id === MARK);
beforeEach(() => { state.active = true; vi.useFakeTimers({ toFake: ["Date"] }); });

describe("public FORGE summaries", () => {
  const CLOCKS = ["2027-01-05T17:00:00Z", "2027-02-02T17:00:00Z", "2027-02-03T17:00:00Z", "2027-03-01T17:00:00Z"];

  it.each(CLOCKS)("scoreboard filters goalie rows at %s", async now => {
    for (const scope of ["all", "goalie"]) {
      const { status, body, text } = await call(scoreboard, { days: "60", scope }, now);
      expect(status).toBe(200);
      expect(log.flatMap(entry => entry.rows).filter(heldGoalie)).toEqual([]);
      expect(new Set(log.map(entry => entry.table))).toEqual(new Set(["forge_served_forecast_ledger", "forge_served_forecast_universe"]));
      expect(text).not.toContain(String(MARK));
      expect(body.goalieHold).toEqual({ withheld: "goalie", notice: NOTICE });
      const goalieDays = body.data.filter((day: any) => day.scores.some((score: any) => score.player_class === "goalie")).map((day: any) => day.served_date);
      expect(goalieDays.every((date: string) => OPEN.includes(date))).toBe(true);
    }
  });

  it("returns every row with the filter off", async () => {
    state.active = false;
    expect((await call(scoreboard, { days: "60", scope: "all" }, CLOCKS[0])).text).toContain(String(MARK));
    expect((await call(accuracy, { days: "90", scope: "goalie" }, CLOCKS[0])).text).toContain("77.77");
  });

  it("scores goalies on other dates", async () => {
    const { body } = await call(scoreboard, { days: "60", scope: "goalie" }, CLOCKS[1]);
    expect(body.data.map((day: any) => day.served_date)).toEqual(OPEN);
  });

  it("returns the same skater figures with the filter on or off", async () => {
    const skaters = (body: any) => JSON.stringify({ days: body.data.map((day: any) => ({ date: day.served_date, scores: day.scores.filter((score: any) => score.player_class === "skater"),
      paired: day.paired.comparisons.filter((pair: any) => pair.player_class === "skater") })), pooled: body.pooled.filter((score: any) => score.player_class === "skater"),
    paired: body.pooledPaired.comparisons.filter((pair: any) => pair.player_class === "skater") });
    for (const now of CLOCKS) {
      state.active = false;
      const oldAll = await call(scoreboard, { days: "60", scope: "all" }, now), oldSkater = await call(scoreboard, { days: "60", scope: "skater" }, now), oldRequests = log.map(entry => `${entry.params}`);
      state.active = true;
      const newAll = await call(scoreboard, { days: "60", scope: "all" }, now), newSkater = await call(scoreboard, { days: "60", scope: "skater" }, now);
      expect(newSkater.text).toBe(oldSkater.text);
      expect(log.map(entry => `${entry.params}`)).toEqual(oldRequests);
      expect(skaters(newAll.body)).toBe(skaters(oldAll.body));
    }
  });

  it.each(CLOCKS)("accuracy filters goalie dates at %s and returns the same skater reply", async now => {
    const goalie = await call(accuracy, { days: "90", scope: "goalie" }, now);
    expect(log.flatMap(entry => entry.rows).filter(item => HELD.includes(item.date))).toEqual([]);
    expect(goalie.text).not.toContain("77.77");
    expect(goalie.body.goalieHold).toEqual({ withheld: "goalie", notice: NOTICE });
    state.active = false;
    const before = await call(accuracy, { days: "90", scope: "skater" }, now);
    state.active = true;
    expect((await call(accuracy, { days: "90", scope: "skater" }, now)).text).toBe(before.text);
  });

  it.each(CLOCKS)("overall accuracy is the skater series on every date at %s", async now => {
    const overall = await call(accuracy, { days: "90", scope: "overall" }, now), requests = log.map(entry => entry.params.get("scope")), skater = await call(accuracy, { days: "90", scope: "skater" }, now);
    expect(requests).toEqual(["eq.skater"]);
    expect(overall.body.data).toEqual(skater.body.data);
    expect(overall.body).toMatchObject({ scope: "overall", population: "skaters_only", goalieHold: { withheld: "goalie", notice: NOTICE } });
    expect(overall.text).not.toContain("77.77");
  });

  it("leaves a date without a skater row out of overall", async () => {
    const at = accuracyRows.findIndex(item => item.date === HELD[1] && item.scope === "skater"), [removed] = accuracyRows.splice(at, 1);
    const { body } = await call(accuracy, { days: "90", scope: "overall" }, CLOCKS[1]);
    accuracyRows.splice(at, 0, removed);
    expect(body.data.map((item: any) => item.date)).toEqual([...HELD, ...OPEN].filter(date => date !== HELD[1]).sort());
    expect(body.data.every((item: any) => item.accuracy === 50)).toBe(true);
  });

  it.each(["2026-12-20", "2027-02-02", "2027-03-01"])("the goalies route returns the notice in place of an error summary for %s", async date => {
    const held = await call(goalies, { date }, `${date}T17:00:00Z`), read = log.filter(entry => entry.table === "forge_projection_calibration_daily").flatMap(entry => entry.rows);
    expect(held.status).toBe(200);
    expect(read).toEqual([]);
    expect(held.body.calibrationHints).toBeNull();
    expect(held.body.diagnostics.notes).toContain(NOTICE);
    expect(held.body.diagnostics.notes.join()).not.toContain("No goalie calibration hints");
    expect(held.text).not.toContain(String(MARK));
    state.active = false;
    expect((await call(goalies, { date }, `${date}T17:00:00Z`)).text).toContain(String(MARK));
  });

  it.each(runs.map(run => [run.as_of_date as string, run.run_id]))("run record %s: every route selects and returns the listed fields", async (date, id) => {
    const now = "2027-03-01T17:00:00Z", replies = { detail: await call(runDetail, { runId: id }, now) } as Record<string, Awaited<ReturnType<typeof call>>>;
    const seen = [...log];
    replies.latestOfDate = await call(runLatest, { date }, now); seen.push(...log);
    replies.latest = await call(runLatest, {}, now); seen.push(...log);
    replies.goalies = await call(goalies, { date, runId: id }, now); seen.push(...log);
    replies.olderGoalies = await call(olderGoalies, { date, runId: id }, now); seen.push(...log);
    for (const [name, reply] of Object.entries(replies)) {
      expect([name, reply.status]).toEqual([name, 200]);
      expect(reply.text).not.toMatch(new RegExp(`${MARK}|accuracy_calibration|future_grade_field|brier_score`));
    }
    for (const entry of seen.filter(entry => entry.table === "forge_runs")) expect(entry.params.get("select")).not.toMatch(/\*|accuracy_calibration|(^|,)metrics(,|$)/);
    // The fields the site's pages use.
    expect(replies.detail.body.data).toMatchObject({ run_id: id, metrics: { games: 8, goalie_rows: 32 }, warnings: ["one line combination was missing"] });
    expect(replies.latestOfDate.body).toMatchObject({ data: { run_id: id, status: "succeeded", metrics: { goalie_rows: 32 } }, scanSummary: { rowCounts: { gamesProcessed: 8, goalieRowsUpserted: 32 } } });
    expect(replies.goalies.body.diagnostics).toMatchObject({ runMetrics: { goalie_rows: 32 }, requested: { runMetrics: { games: 8 } }, resolved: { runMetrics: { games: 8 } } });
    // The older address has its own code and reply.
    expect(Object.keys(replies.olderGoalies.body).filter(key => /calibration|metrics/i.test(key))).toEqual([]);
  });

  it("a run record is read by its listed fields", () => {
    expect(PUBLIC_RUN_COLUMNS).not.toMatch(/\*|accuracy|calibration|brier|(^|,)metrics(,|$)/);
    expect(publicRunRecord(runs[2])).toEqual({ run_id: runId(3), as_of_date: "2026-12-15", status: "succeeded", created_at: "2026-12-15T10:05:00+00:00", updated_at: "2026-12-15T10:06:00+00:00", git_sha: SHA, notes: null,
      metrics: { games: 8, goalie_rows: 32, player_rows: 640, warnings: ["one line combination was missing"], execution_scope: { mode: "full_slate", requested_game_ids: [] } } });
  });

  it("the goalie summary uses both of its dates", async () => {
    calibrationRows.push({ ...calibrationRows.at(-1)!, date: "2026-12-15", projection_date: "2026-12-14" }, { ...calibrationRows.at(-1)!, date: "2026-12-14", projection_date: "2026-12-15" });
    try {
      for (const date of ["2026-12-14", "2026-12-15", "2027-03-01"]) {
        const reply = await call(goalies, { date }, "2027-03-01T17:00:00Z");
        expect([reply.body.calibrationHints?.sourceDate ?? null, reply.text.includes(String(MARK))]).toEqual([date > "2026-12-14" ? null : "2026-12-14", false]);
        expect(reply.body.diagnostics.notes.includes(NOTICE)).toBe(date > "2026-12-14");
      }
    } finally { calibrationRows.splice(-2); }
  });

  it("the pages that load these routes read the replies", async () => {
    const now = "2027-01-20T17:00:00Z", latest = await call(runLatest, {}, now), board = await call(goalies, { date: "2027-01-20" }, now), points = await fetchHomepageAccuracyPoints({ supabase: state.db, currentDate: "2027-01-20" });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => { const body = String(input).startsWith("/api/v1/runs/latest") ? latest.body : String(input).startsWith("/api/v1/forge/goalies") ? board.body : {}; return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }); }));
    try {
      const command = await loadCommandCenterData({ date: "2027-01-20" } as any);
      expect(command.modules.runStatus.data).toMatchObject({ data: { run_id: runId(5) } });
      expect(JSON.stringify(command)).not.toMatch(new RegExp(`${MARK}|accuracy_calibration`));
    } finally { vi.unstubAllGlobals(); }
    // Goalie risk card and FORGE dashboard.
    expect(JSON.stringify(normalizeGoalieResponse(board.body))).not.toContain(String(MARK));
    // Homepage.
    expect(points.every(point => point.value === 0.5 && point.population === "skaters_only")).toBe(true);
  });

  it("Start Chart validation box: shows a review or the notice", () => {
    const hash = (letter: string) => letter.repeat(64), policy = { version: "starter-board-policy-v1", featureDefinitionHash: hash("a"), candidateRuleHash: hash("b"), refitPolicyHash: hash("c"),
      components: [{ component: "goalie_start", baselineId: "FORGE", primaryTarget: "goalie_start", primaryMetric: "log_loss", protectedMetrics: [{ target: "goalie_start", metric: "mae" }], probability: true }] };
    const review = (kind: string, windowStart: string, windowEnd: string, value: number) => ({ id: `review-${kind}-${windowEnd}`, kind, report_hash: hash("d"), report: { contractVersion: "starter-board-review-v1", evaluationVersion: "daily-v1", policyHash: hash("a"), dataHash: hash("b"), forecastHash: hash("c"),
      asOf: `${windowEnd}T20:00:00Z`, windowStart, windowEnd, evidenceClass: "captured_live", gameType: "regular_season", settledGames: value, settledSlates: 2, settledForecasts: value, metrics: [{ target: "goalie_start", metric: "log_loss", value, samples: 1 }],
      comparisons: [{ component: "goalie_start", candidateId: `candidate-${value}`, baselineId: "FORGE", games: 2, slates: 2, primaryTarget: "goalie_start", primaryMetric: "log_loss", baselineLoss: value, candidateLoss: value, improvementLow95: 0, improvementHigh95: 0,
        secondary: [{ target: "goalie_start", metric: "mae", relativeDegradation: 0, lower95: 0, upper95: 0 }], positiveLabels: 1, negativeLabels: 1 }] } });
    const boxWith = (isHeld: typeof touchesGoalieStudyHold | undefined, ...reviews: unknown[]) => { const value = normalizeBoardValidationDisclosure(JSON.parse(JSON.stringify(buildBoardValidationDisclosure({ startedOn: "2026-10-07", liveRegularSlates: 100, reviews, release: { id: "r", release_key: "k", code_version: "s", model_identity: "FORGE", evaluation_version: "daily-v1", policy_hash: hash("a"), policy } }, "2027-02-10", false, isHeld))))!;
      return { value, all: JSON.stringify(value) + renderToStaticMarkup(createElement(StarterBoardValidation, { validation: value })) }; };
    const box = (...reviews: unknown[]) => boxWith((start, end) => touchesGoalieStudyHold(start, end), ...reviews);
    const open = review("weekly", "2026-12-08", "2026-12-14", 12), later = review("weekly", "2027-02-01", "2027-02-07", 13);
    for (const held of [review("weekly", "2026-12-09", "2026-12-15", MARK), review("day30", "2026-11-20", "2027-02-05", MARK), review("weekly", "2026-12-20", "2026-12-26", MARK), review("weekly", "2027-01-31", "2027-02-06", MARK)]) {
      const alone = box(held), beside = box(held, open);
      expect(alone.all).not.toContain(String(MARK));
      expect(alone.value).toMatchObject({ status: "collecting_evidence", latestReview: null, evaluatedForecasts: null, reviewHeld: true });
      for (const shown of [alone, beside]) expect([shown.all.split(`<p>${UNAVAILABLE}</p>`).length, shown.all.includes("Skater metrics remain available")]).toEqual([2, false]);
      expect(beside.all).not.toContain(String(MARK));
      expect(beside.value).toMatchObject({ status: "review_available", evaluatedForecasts: 12, latestReview: { metrics: [{ value: 12 }] }, reviewHeld: true });
    }
    for (const shown of [open, later]) expect([box(shown).value.reviewHeld, box(shown).all.includes(UNAVAILABLE)]).toEqual([undefined, false]);
    // Without a date check no review is shown.
    expect(boxWith(undefined, open).value).toMatchObject({ latestReview: null, reviewHeld: true });
    // With the filter off, the same review is shown.
    state.active = false;
    expect(box(review("weekly", "2026-12-20", "2026-12-26", MARK)).all).toContain(String(MARK));
  });

  it("filters at every date and days edge", async () => {
    const kept: string[] = [];
    for (const now of ["2026-12-14T17:00:00Z", "2026-12-15T04:59:59Z", "2026-12-15T05:00:00Z", "2027-01-31T17:00:00Z", "2027-02-01T05:00:00Z", "2027-02-02T17:00:00Z", "2027-03-01T17:00:00Z", "2027-04-01T17:00:00Z"]) {
      for (const days of ["1", "2", "14", "60"]) for (const scope of ["all", "goalie", "skater"]) kept.push((await call(scoreboard, { days, scope }, now)).text);
      for (const days of ["1", "2", "90"]) for (const scope of ["overall", "goalie", "skater"]) for (const endDate of [undefined, "2026-12-14", "2026-12-15", "2027-01-31", "2027-02-01"])
        kept.push((await call(accuracy, { days, scope, ...(endDate ? { endDate } : {}) }, now)).text);
    }
    expect(kept.length).toBe(8 * (12 + 45));
    expect(kept.filter(text => text.includes(String(MARK)) || text.includes("77.77"))).toEqual([]);
  });

  it("refuses bad input", async () => {
    for (const [handler, query] of [[runDetail, {}], [runLatest, { date: "2026-12-15'" }], [goalies, { date: "x" }], [accuracy, { scope: "goalies" }], [accuracy, { days: "91" }], [runDetail, { runId: runId(9) }]] as Array<[any, Record<string, string>]>) {
      const reply = await call(handler, query, CLOCKS[0]);
      expect([reply.status >= 400 && reply.status < 500, reply.text.includes(String(MARK))]).toEqual([true, false]);
    }
    const { status, text } = await call(scoreboard, { days: "61", scope: "goalie" }, CLOCKS[0]);
    expect([status, log.length, text.includes(String(MARK))]).toEqual([400, 0, false]);
  });

  it("says the one sentence wherever goalie figures are missing", async () => {
    const now = "2027-01-20T17:00:00Z", said = [await call(scoreboard, { days: "60", scope: "all" }, now), await call(scoreboard, { days: "60", scope: "goalie" }, now), await call(accuracy, { days: "90", scope: "goalie" }, now),
      await call(accuracy, { days: "90", scope: "overall" }, now), await call(goalies, { date: "2027-01-20" }, now)];
    for (const { body, text } of said) expect([text.includes(NOTICE), /study/i.test(text), Object.keys(body.goalieHold ?? { withheld: 1, notice: 1 })]).toEqual([true, false, ["withheld", "notice"]]);
    expect(said.map(({ body }) => Boolean(body.goalieHold))).toEqual([true, true, true, true, false]);
    for (const { text } of [await call(scoreboard, { days: "60", scope: "skater" }, now), await call(accuracy, { days: "90", scope: "skater" }, now), await call(runLatest, {}, now)]) expect([text.includes(NOTICE), /study/i.test(text)]).toEqual([false, false]);
  });

  it("gives no figure, rather than a zero, when every goalie row is inside the window", async () => {
    const now = "2027-01-20T17:00:00Z", score = await call(scoreboard, { days: "10", scope: "goalie" }, now), series = await call(accuracy, { days: "90", scope: "goalie", endDate: "2027-01-20" }, now);
    expect(score.body).toMatchObject({ data: [], pooled: [], empty: true, goalieHold: { notice: NOTICE } });
    expect(series.body.data.map((item: any) => item.date)).toEqual(["2026-12-14"]);
  });

  it("ships switched on", async () => {
    expect((await vi.importActual<any>("lib/forge-accountability/goalieStudyHoldout")).GOALIE_STUDY_HOLD_ACTIVE).toBe(true);
  });
});
