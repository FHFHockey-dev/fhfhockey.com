import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const mocks = vi.hoisted(() => ({ flags: { observations: false, entryServing: false, carryForward: false }, read: vi.fn(), navigation: vi.fn(), reports: vi.fn(), from: vi.fn() }));
vi.mock("lib/lines/types", async (load) => ({ ...await load<object>(), lineSnapshotFlags: () => mocks.flags }));
vi.mock("lib/lines/service", async (load) => ({
  ...await load<typeof import("lib/lines/service")>(), readGameLines: mocks.read, readReportGames: mocks.navigation,
}));
vi.mock("lib/supabase/server", () => ({ default: { from: mocks.from } }));
vi.mock("lib/sources/tweetProjectionStorage", () => ({ fetchTweetProjectionReports: mocks.reports }));
import handler from "pages/api/v1/lines/projected";
import { fixtureResponse, fixtureUnit } from "lib/lines/testFixtures";
import type { LineGame } from "lib/lines/types";

const request = async (query: Record<string, unknown> = {}, method = "GET") => {
  const res = { code: 200, body: undefined as any, headers: {} as Record<string, string>, status(code: number) { this.code = code; return this; }, json(body: unknown) { this.body = body; return this; }, setHeader(name: string, value: string) { this.headers[name] = value; }, end() {} };
  await handler({ query, method } as any, res as any); return res;
};
beforeEach(() => { vi.clearAllMocks(); mocks.flags = { observations: true, entryServing: true, carryForward: true }; mocks.read.mockResolvedValue(fixtureResponse()); });
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
describe("shared game/team Lines API", () => {
  it("uses one contract for team and game routes without writing on GET", async () => {
    expect((await request({ teamId: "14" })).body.mode).toBe("snapshots");
    expect(mocks.read).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ teamId: 14, gameId: undefined }));
    await request({ gameId: "2026010001" });
    expect(mocks.read).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ gameId: 2026010001, teamId: undefined }));
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it.each([{ teamId: "0" }, { gameId: "-1" }, { teamId: ["14"] }, { teamId: "NaN" }, { gameId: "9007199254740992" }])("rejects invalid scope %j", async (query) => {
    expect((await request(query)).code).toBe(400); expect(mocks.read).not.toHaveBeenCalled();
  });
  it("requires a scope and preserves team participation validation", async () => {
    const missing = await request();
    expect(missing.code).toBe(400); expect(missing.body).toEqual({ error: "A teamId or gameId query parameter is required" }); expect(mocks.read).not.toHaveBeenCalled();
    mocks.read.mockResolvedValue({ ...fixtureResponse(), game: null });
    expect((await request({ teamId: "99", gameId: "2026010001" })).code).toBe(404);
  });
  it("returns an unavailable state if the snapshot store cannot be read", async () => {
    mocks.read.mockRejectedValue(new Error("migration absent"));
    expect((await request({ teamId: "14" })).code).toBe(503);
  });
  it("preserves disabled legacy publishing when entry-serving control is off", async () => {
    mocks.flags.entryServing = false;
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "false");
    expect((await request({ teamId: "14" })).body.enabled).toBe(false);
    expect(mocks.read).not.toHaveBeenCalled(); vi.unstubAllEnvs();
  });
  it("accepts only GET", async () => { expect((await request({ teamId: "14" }, "POST")).code).toBe(405); });
});

describe("legacy team report recency", () => {
  beforeEach(() => {
    mocks.flags.entryServing = false;
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-12T23:00:00Z"));
    mocks.reports.mockReset(); mocks.from.mockReset();
  });
  const query = (data: unknown, error: unknown = null) => {
    const chain: any = {};
    for (const method of ["select", "eq", "gte", "lt", "order", "limit"]) chain[method] = vi.fn(() => chain);
    chain.maybeSingle = vi.fn().mockResolvedValue({ data, error });
    mocks.from.mockReturnValue(chain); return chain;
  };
  type NavigationGame = Pick<LineGame, "id" | "date" | "homeTeamId" | "awayTeamId" | "homeAbbreviation" | "awayAbbreviation">;
  function scheduledGame(game: NavigationGame, scheduledStart = game.date + "T23:00:00Z"): LineGame {
    return { ...game, scheduledStart, phase: "scheduled", actualStart: null, observedAt: null,
      stateSource: "schedule", scheduleIdentity: `fixture:${game.id}:${scheduledStart}`, replacesGameId: null };
  }
  function selectGame(game: LineGame) {
    const { id, date, homeTeamId, awayTeamId, homeAbbreviation, awayAbbreviation } = game;
    mocks.navigation.mockResolvedValue({ selectedGame: game, selectedGameId: id,
      games: [{ id, date, homeTeamId, awayTeamId, homeAbbreviation, awayAbbreviation }] });
  }

  it("uses the latest retained day within seven prior days when today has no reports", async () => {
    const chain = query({ report_date: "2026-11-11" });
    const retained = { key: "older-report", publishedAt: null, text: "Retained source text" };
    mocks.reports.mockResolvedValueOnce([]).mockResolvedValueOnce([retained]);
    const result = await request({ teamId: "54" });
    expect(result.code).toBe(200);
    expect(result.body.reportScope).toEqual({ requestedDate: "2026-11-12", reportDate: "2026-11-11", fallback: true });
    expect(result.body.reports).toEqual([retained]);
    expect(chain.eq).toHaveBeenCalledWith("team_id", 54);
    expect(chain.gte).toHaveBeenCalledWith("report_date", "2026-11-05");
    expect(chain.lt).toHaveBeenCalledWith("report_date", "2026-11-12");
    expect(chain.limit).toHaveBeenCalledWith(1);
    expect(mocks.reports).toHaveBeenLastCalledWith(expect.anything(), { teamId: 54, date: "2026-11-11" });
  });
  it("keeps today's reports and avoids the fallback query, using Eastern today", async () => {
    vi.setSystemTime(new Date("2026-11-13T04:30:00Z"));
    const current = { key: "current-report", publishedAt: null };
    mocks.reports.mockResolvedValue([current]);
    const result = await request({ teamId: "54" });
    expect(result.body.reports).toEqual([current]);
    expect(result.body.reportScope).toEqual({ requestedDate: "2026-11-12", reportDate: "2026-11-12", fallback: false });
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("preserves a complete unbound report in the source rail without selecting its units for the matchup", async () => {
    const date = "2026-11-12";
    const game = { id: 2026020296, date, awayTeamId: 54, homeTeamId: 7, awayAbbreviation: "VGK", homeAbbreviation: "BUF" };
    selectGame(scheduledGame(game));
    const report = { teamId: 54, key: "unbound", date, gameId: null, publishedAt: date + "T20:00:00Z",
      interpretation: { units: [fixtureUnit(["A","B","C","D","E"], "pp", 1), fixtureUnit(["F","G","H","I","J"], "pp", 2)] } };
    mocks.reports.mockResolvedValue([report]);
    const result = await request({ teamId: "54", view: "game" });
    expect(result.body).toMatchObject({ reports: [report], sets: [] });
    expect(result.body.navigation).toEqual({ selectedGameId: game.id, games: [game] });
    // Existing publication-date clients may still inspect the report's unbound practice units.
    expect((await request({ teamId: "54" })).body.sets).toHaveLength(1);
    expect(mocks.navigation).toHaveBeenCalledTimes(1);
  });
  it("retains both captured Saturday injury texts without assigning either to Anaheim or its Sunday game", async () => {
    const captured = JSON.parse(readFileSync(resolve(process.cwd(), "../tasks/artifacts/same-day-news-lines-2026-11-18/ANA-RELEASE-REPORTS.json"), "utf8"));
    selectGame(scheduledGame(captured.game));
    mocks.reports.mockResolvedValue(captured.reports);
    const { body } = await request({ teamId: "24", gameId: String(captured.game.id), view: "game" });
    expect(body.reports).toHaveLength(5);
    for (const prefix of ["72878a3ccb14", "ab60867ee60e"]) {
      const original = captured.reports.find((report: { key: string }) => report.key.startsWith(prefix));
      const shown = body.reports.find((report: { key: string }) => report.key === original.key);
      expect(shown).toMatchObject({ text: original.text, publishedAt: original.publishedAt, receivedAt: original.receivedAt,
        teamId: null, teamAbbreviation: null, gameId: null, interpretation: { context: "unknown", units: [], events: [] } });
      expect(shown.reportedStarter).toBeUndefined();
    }
    for (const key of ["18dac0d07888", "051d74f381be", "beebfe3e177c"]) {
      expect(body.reports.find((r: { key: string }) => r.key.startsWith(key))).toMatchObject({ teamId: 24, gameId: captured.game.id });
    }
    expect(body.reports.find((r: { key: string }) => r.key.startsWith("18dac0d07888")).interpretation.units).toHaveLength(7);
    expect(body.sets).toEqual([]); // The captured lineup has an incomplete forward unit.
    expect(captured.reports[3].gameId).toBe(captured.game.id);
  });

  const captured = { ...JSON.parse(readFileSync(resolve(process.cwd(), "../tasks/artifacts/same-day-news-lines-2026-11-18/BUF-VGK-REPORT-ROWS.json"), "utf8"))[1].payload,
    verifiedOriginalAuthor: "ByMHarrington" };
  const matchup = { id: captured.gameId, date: captured.date, awayTeamId: 54, homeTeamId: 7, awayAbbreviation: "VGK", homeAbbreviation: "BUF" };
  const selectedMatchup = scheduledGame(matchup, "2026-11-08T20:30:00Z");
  function useMatchupSnapshots() {
    mocks.flags.entryServing = true;
    const fixture = fixtureResponse();
    const snapshot = { ...fixture, game: selectedMatchup, teams: [54, 7].map(teamId => ({ ...fixture.teams[0], teamId })) };
    mocks.read.mockResolvedValue(snapshot);
    return snapshot;
  }
  it("shows a named pregame decision after arrival and removes it when a newer ruling arrives", async () => {
    mocks.flags.entryServing = true;
    const snapshot = fixtureResponse();
    const game = { ...snapshot.game, id: 2026020315, date: "2026-11-14", homeTeamId: 8, awayTeamId: 21,
      homeAbbreviation: "MTL", awayAbbreviation: "COL", scheduledStart: "2026-11-15T00:00:00Z", actualStart: null };
    const team = { ...snapshot.teams[0], teamId: 8 };
    mocks.read.mockResolvedValue({ ...snapshot, game, teams: [team] });
    const event = { teamId: 8, playerId: 8476875, playerName: "Mike Matheson", kind: "participation", state: "game_time_decision" };
    const reported = { teamId: 8, gameId: game.id, date: game.date, originalPublishedAt: "2026-11-14T16:12:13.000Z",
      receivedAt: "2026-11-14T16:14:10.416757Z", verifiedOriginalAuthor: "HabsInHighHeels",
      originalUrl: "https://x.com/HabsInHighHeels/status/2121637334458474582",
      text: "#Habs Martin St-Louis says Mike Matheson will be a game-time decision tonight",
      interpretation: { context: "game", units: [], events: [event] } };
    const updated = { ...reported, originalPublishedAt: "2026-11-14T17:00:00Z", receivedAt: "2026-11-14T17:01:00Z",
      originalUrl: "https://x.com/FixtureReporter/status/2121649358238646272", verifiedOriginalAuthor: "FixtureReporter",
      text: "Mike Matheson is out tonight.",
      interpretation: { ...reported.interpretation, events: [{ ...event, kind: "injury", state: "ruled_out" }] } };
    mocks.reports.mockResolvedValue([reported, updated]);
    const readAt = async (time: string) => {
      vi.setSystemTime(new Date(time));
      return (await request({ gameId: String(game.id) })).body.teams[0];
    };
    expect((await readAt("2026-11-14T16:13:00Z")).gameTimeDecisionReports).toEqual([]);
    expect((await readAt("2026-11-14T16:30:00Z")).gameTimeDecisionReports).toEqual([{
      playerName: event.playerName, playerId: event.playerId, postedAt: reported.originalPublishedAt, receivedAt: reported.receivedAt,
      author: reported.verifiedOriginalAuthor, originalUrl: reported.originalUrl }]);
    expect(await readAt("2026-11-14T17:02:00Z")).toMatchObject({
      gameTimeDecisionReports: [], entry: snapshot.teams[0]!.entry, ppDefaults: snapshot.teams[0]!.ppDefaults });
  });
  it("credits only Hill's side in the snapshot response and keeps a read failure separate from the frozen lineup", async () => {
    const snapshot = useMatchupSnapshots();
    mocks.reports.mockResolvedValueOnce([captured]);
    const { body } = await request({ gameId: String(matchup.id) });
    expect(mocks.reports).toHaveBeenCalledWith(expect.anything(), { snapshotTeamIds: [54, 7], gameId: matchup.id,
      date: matchup.date, games: [selectedMatchup], selectedGoaliePair: { game: selectedMatchup, asOf: new Date().toISOString() } });
    expect(body.teams[0].goalieReports).toMatchObject([{ starter: { playerName: "Adin Hill", status: "confirmed" },
      originalUrl: captured.originalUrl, postedAt: captured.originalPublishedAt, receivedAt: captured.receivedAt }]);
    expect(body.teams[1].goalieReports).toEqual([]);
    mocks.reports.mockRejectedValueOnce(new Error("incomplete revision set"));
    const failed = await request({ gameId: String(matchup.id) });
    expect(failed.code).toBe(200);
    expect(failed.body.teams[0]).toMatchObject({ goalieReports: null, entry: snapshot.teams[0]!.entry, ppDefaults: snapshot.teams[0]!.ppDefaults });
  });
  it.each([
    ["opposite side", (r: any) => { r.interpretation.events[0].teamId = 7; }],
    ["unbound", (r: any) => { r.gameId = null; }],
    ["different game date", (r: any) => { r.date = "2026-11-09"; }],
    ["prior game", (r: any) => { r.gameId--; }],
    ["backup", (r: any) => { r.interpretation.events[0].goalieRole = "backup"; }],
    ["listed pair", (r: any) => { r.interpretation.units = [{ ...fixtureUnit(["Ellis", "Hill"], "goalie", 1), listing: "pipe_pair" }]; }],
    ["observational", (r: any) => { r.interpretation.events[0].observation = "first_off"; }],
    ["practice context", (r: any) => { r.interpretation.context = "practice"; }],
    ["historical wording", (r: any) => { r.text = "Yesterday: " + r.text; }],
    ["another named weekday", (r: any) => { r.text = "Adin Hill starts Thursday vs Buffalo Sabres"; r.interpretation.events[0].evidence.text = r.text; }],
    ["conflicting review", (r: any) => { r.interpretation.events[0].reviewReason = "conflicting_claims"; }],
    ["two starters on one side", (r: any) => { r.interpretation.events.push({ ...r.interpretation.events[0], playerId: 1, playerName: "Other Goalie" }); }],
    ["mismatched original clock", (r: any) => { r.originalPublishedAt = r.receivedAt; }],
    ["relay byline", (r: any) => { r.originalUrl = r.originalUrl.replace("ByMHarrington", "GameDayGoalies"); }],
    ["pending original", (r: any) => { delete r.verifiedOriginalAuthor; }],
    ["mismatched byline", (r: any) => { r.verifiedOriginalAuthor = "AnotherReporter"; }],
    ["event for another day", (r: any) => { r.interpretation.events[0].effectiveDate = "2026-11-09"; }],
    ["unverified evidence", (r: any) => { r.interpretation.events[0].evidence.text = "Hill was named the starter."; }],
  ] as const)("preserves source wording without a starter label for %s", async (_reason, edit) => {
    const report = structuredClone(captured);
    edit(report);
    selectGame(selectedMatchup);
    mocks.reports.mockResolvedValue([report]);
    const result = await request({ teamId: "54", gameId: String(matchup.id), view: "game" });
    expect(result.body.reports[0].text).toBe(report.text);
    expect(result.body.reports[0].reportedStarter).toBeUndefined();
    useMatchupSnapshots();
    const snapshot = await request({ gameId: String(matchup.id) });
    expect(snapshot.body.teams.flatMap((team: any) => team.goalieReports).filter((row: any) => row.starter)).toEqual([]);
    if (_reason === "practice context") expect(snapshot.body.teams[0].goalieReports).toEqual([]);
    if (_reason === "mismatched byline") expect(snapshot.body.teams[0].goalieReports[0]).toMatchObject({ author: null, postedAt: null });
  });
  it.each([
    ["That indicates he should start tonight against Buffalo.", true, "dated opponent"],
    ["That indicates he should start against Buffalo tonight.\n\n#Sabres", true, "matchup hashtag"],
    ["", false, "observation only"],
    ["That indicates he should start tonight against Vancouver.", false, "different opponent"],
    ["That indicates he should start tomorrow against Buffalo.", false, "different day"],
    ["That indicates he should not start tonight against Buffalo.", false, "negated"],
    ["That indicates he should start tonight against Buffalo. Correction: he will back up.", false, "corrected"],
    ["That indicates he should start tonight against Buffalo. #Correction", false, "qualified hashtag"],
    ["That indicates he should start tonight against Buffalo.", false, "wrong author"],
    ["That indicates he should start tonight against Buffalo.", false, "stale span"],
    ["That indicates he should start tonight against Buffalo.", false, "late receipt"],
    ["That indicates he should start tonight against Buffalo.", false, "conflicting report"],
    ...["GameDayGoalies", "GameDayLines", "GameDayNewsNHL", "CcCMiddleton"].map(author =>
      ["That indicates he should start tonight against Buffalo.", false, `relay ${author}`] as const),
  ] as const)("reads the reporter's separate first-off projection: %s (%s, %s)", async (prediction, eligible, variation) => {
    const report = structuredClone(captured);
    const game = { ...matchup, scheduledStart: "2026-11-08T22:00:00Z" };
    if (variation.startsWith("relay ")) {
      report.verifiedOriginalAuthor = variation.slice(5);
      report.originalUrl = report.originalUrl.replace("ByMHarrington", report.verifiedOriginalAuthor);
    }
    const prefix = variation === "wrong author" ? "RT @AnotherReporter: " : `RT @${report.verifiedOriginalAuthor}: `;
    const observed = "Adin Hill is the first goaltender off the ice this morning.";
    report.text = prefix + observed + "\n\n" + prediction;
    Object.assign(report.interpretation.events[0], { state: "projected", observation: "first_off",
      modality: "observation", resolutionBasis: "full_name",
      evidence: { start: variation === "stale span" ? 0 : prefix.length, end: prefix.length + observed.length, text: observed } });
    if (variation === "late receipt") report.receivedAt = game.scheduledStart;
    if (variation === "conflicting report") report.reviewReason = "conflicting_claims";
    mocks.navigation.mockResolvedValue({ selectedGameId: game.id, games: [game] });
    mocks.reports.mockResolvedValue([report]);
    const response = await request({ teamId: "54", gameId: String(game.id), view: "game" });
    const shown = response.body.reports[0];
    expect(shown.text).toBe(report.text);
    expect(shown.reportedStarter?.status).toBe(eligible ? "projected" : undefined);
  });
  it("attributes a written projection to its reporter and derives the side from the event independently of name order", async () => {
    const report = structuredClone(captured);
    report.text = "Adin Hill expected to start vs Colten Ellis tonight. #VGK #Sabres";
    Object.assign(report.interpretation.events[0], { state: "projected", modality: "tentative",
      evidence: { start: 0, end: 27, text: "Adin Hill expected to start" } });
    selectGame(selectedMatchup);
    mocks.reports.mockResolvedValue([report]);
    const result = await request({ teamId: "54", gameId: String(matchup.id), view: "game" });
    expect(result.body.reports[0].reportedStarter).toEqual({ status: "projected", author: "ByMHarrington",
      playerId: 8478499, playerName: "Adin Hill", teamAbbreviation: "VGK" });
  });
  it("loads only the selected game's last stored state at the request clock", async () => {
    const asOf = "2026-11-08T20:42:00.000Z";
    const onTime = { ...selectedMatchup, phase: "live", actualStart: "2026-11-08T20:40:00Z", observedAt: "2026-11-08T20:41:00Z" };
    const later = { ...onTime, actualStart: "2026-11-08T20:38:00Z", observedAt: "2026-11-08T20:45:00Z" };
    const states = [later, onTime];
    vi.setSystemTime(new Date(asOf));
    selectGame(selectedMatchup);
    let rows = states;
    const query = {
      select: vi.fn(() => query),
      eq: vi.fn((_column, gameId) => { rows = rows.filter(row => row.id === gameId); return query; }),
      lte: vi.fn((_column, cutoff) => { rows = rows.filter(row => Date.parse(row.observedAt) <= Date.parse(cutoff)); return query; }),
      order: vi.fn(() => query),
      limit: vi.fn(async limit => ({ data: rows.slice(0, limit).map(payload => ({ payload })), error: null })),
    };
    mocks.from.mockImplementation(table => {
      expect(table).toBe("line_game_state_observations");
      return query;
    });
    mocks.reports.mockImplementationOnce(async (_client, input) => {
      expect(input).toMatchObject({ teamId: 54, gameId: matchup.id, date: matchup.date,
        selectedGoaliePair: { game: selectedMatchup, asOf } });
      expect(await input.selectedGoaliePair.loadActualStart()).toBe(onTime.actualStart);
      return [captured];
    });
    const result = await request({ teamId: "54", gameId: String(matchup.id), view: "game" });
    expect(result.code).toBe(200);
    expect(result.body.reports[0].reportedStarter?.playerId).toBe(8478499);
    expect(query.select).toHaveBeenCalledWith("payload");
    expect(query.eq).toHaveBeenCalledWith("game_id", matchup.id);
    expect(query.lte).toHaveBeenCalledWith("observed_at", asOf);
    expect(query.order).toHaveBeenCalledWith("observed_at", { ascending: false });
    expect(query.limit).toHaveBeenCalledWith(1);
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });
  it("does not broaden an exact game's empty report result", async () => {
    const game = { id: 2026020296, date: "2026-11-11", homeTeamId: 54, awayTeamId: 7 };
    query(game); mocks.reports.mockResolvedValue([]);
    const result = await request({ teamId: "54", gameId: "2026020296" });
    expect(result.body.reportScope.fallback).toBe(false);
    expect(mocks.reports).toHaveBeenCalledTimes(1);
    expect(mocks.reports).toHaveBeenCalledWith(expect.anything(), { teamId: 54, date: game.date, gameId: game.id, games: [game] });
    expect(mocks.from).toHaveBeenCalledTimes(1);
    expect(mocks.from).toHaveBeenCalledWith("games");
  });
  it.each([null, { report_date: "2026-10-01" }, { report_date: "2026-11-13" }])("keeps empty state without a recent retained date: %j", async (data) => {
    query(data); mocks.reports.mockResolvedValue([]);
    const result = await request({ teamId: "54" });
    expect(result.body.reportScope.fallback).toBe(false);
    expect(mocks.reports).toHaveBeenCalledTimes(1);
  });
  it("reports a store failure rather than pretending there are no posts", async () => {
    query(null, new Error("unavailable")); mocks.reports.mockResolvedValue([]);
    expect((await request({ teamId: "54" })).code).toBe(503);
  });
});
