import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ProjectedLineups from "components/LineCombinations/ProjectedLineups";
import { type GameLinesResponse, type LineGame } from "lib/lines/types";
import { reasons, type Cue, type SkaterNote } from "./availability";
import { readTeamAvailability } from "./availability.server";

const at = "2027-01-02T22:00:00.000Z";
const game: LineGame = {
  id: 7, date: "2027-01-02", homeTeamId: 52, awayTeamId: 15, homeAbbreviation: "WPG", awayAbbreviation: "WSH",
  scheduledStart: "2027-01-02T23:00:00.000Z", phase: "pregame", observedAt: at, actualStart: null, stateSource: "fixture",
  scheduleIdentity: "7:fixture", replacesGameId: null,
};
const data: GameLinesResponse = {
  enabled: true, status: "ready", mode: "snapshots", game, games: [game],
  teams: [{ teamId: 52, abbreviation: "WPG", entry: null, entryRevisions: [], fallback: null, ppDefaults: [],
    history: [], observations: [], feed: [], unresolved: [], conflicts: [] }],
  entryView: { mode: "expected", frozenAt: null, basis: null }, controls: { entryServing: true, observations: true, carryForward: false },
};
const fetchGame = vi.fn();
beforeEach(() => {
  vi.useFakeTimers().setSystemTime(new Date(at));
  vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true");
  vi.stubGlobal("fetch", fetchGame);
});
afterEach(() => {
  cleanup();
  fetchGame.mockReset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
function card(cue: Cue, minutes = 10, change: Partial<SkaterNote> = {}) {
  const publishedAt = new Date(Date.parse(at) - minutes * 60_000).toISOString();
  const id = String((BigInt(Date.parse(publishedAt)) - BigInt(1288834974657)) << BigInt(22));
  const note: SkaterNote = { playerId: 123, name: "Sam Birch", teamId: 52, club: "WPG", position: "C", gameId: 7, endRule: "game",
    author: "fixturebeat", id, url: "https://x.com/fixturebeat/status/" + id, publishedAt, date: game.date, cue, reason: reasons[cue], ...change };
  return { id, published_at: at, updated_at: at, notes: [note] };
}
async function load(rows = [card("option")], error = false, count = rows.length) {
  const query = {
    select: vi.fn(() => query), eq: vi.fn(() => query), gte: vi.fn(() => query), lte: vi.fn(() => query), order: () => query,
    limit: vi.fn(async () => ({ data: rows, error, count })),
  };
  const client = { from: vi.fn(() => query) };
  const result = await readTeamAvailability(client, 52);
  expect(client.from).toHaveBeenCalledExactlyOnceWith("news_feed_items");
  expect(query.select).toHaveBeenCalledWith("id,published_at,updated_at,notes:metadata->skaterAvailabilityV1", { count: "exact" });
  expect(query.eq).toHaveBeenCalledWith("team_id", 52);
  expect(query.eq).toHaveBeenCalledWith("card_status", "published");
  expect(query.gte).toHaveBeenCalledWith("published_at", "2027-01-01T05:00:00.000Z");
  expect(query.limit).toHaveBeenCalledWith(301);
  return result;
}
async function open(response: GameLinesResponse, rows = [card("option")]) {
  const availability = await load(rows);
  fetchGame.mockResolvedValue({ ok: true, json: async () => response });
  await act(async () => { render(<ProjectedLineups gameId={7} teamId={52} availability={availability} />); });
}
const list = () => screen.queryByRole("region", { name: "Pregame availability" });

it("selects only the named field and lets a newer game PP reverse Out on Lines", async () => {
  const rows = [card("power_play", 4), card("out", 25)];
  const result = await load(rows);
  expect(result?.reports).toMatchObject([{ status: "Back", cue: "power_play" }]);
  expect((await load([card("out", 1), ...rows]))?.reports).toMatchObject([{ status: "Out" }]);
  expect((await load([card("ir", 25), card("practice", 4)]))?.reports).toMatchObject([{ status: "Questionable" }]);
  expect((await load([card("practice", 4), card("return", 25)]))?.reports ?? []).toEqual([]);
  expect((await load([card("practice", 4)]))?.reports ?? []).toEqual([]);
});
it("hides overflow, failure, incomplete reads and malformed or foreign notes", async () => {
  expect(await load([card("out")], true)).toBeNull();
  expect(await load([card("out")], false, 2)).toBeNull();
  expect(await load(Array.from({ length: 301 }, (_, i) => card("out", i)))).toBeNull();
  expect((await load(Array.from({ length: 300 }, (_, i) => card("out", i))))?.reports).toHaveLength(1);
  for (const change of [{ position: "G" }, { teamId: 15, club: "WSH" }, { author: "gamedaygoalies" }]) {
    expect(await load([card("out", 1, change)])).toBeNull();
  }
});
it("does not query before activation or when game entry is disabled", async () => {
  const from = vi.fn();
  vi.setSystemTime(Date.parse("2027-01-01T04:59:59.999Z"));
  expect(await readTeamAvailability({ from }, 52)).toBeNull();
  vi.setSystemTime(Date.parse(at));
  vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "false");
  expect(await readTeamAvailability({ from }, 52)).toBeNull();
  expect(from).not.toHaveBeenCalled();
});
it("hides notes on failed refresh while preserving the old lineup", async () => {
  await open(data);
  expect(list()?.textContent).toContain("Sam Birch");
  expect(list()?.textContent).toContain("Questionable");
  expect(list()?.textContent).toContain("reported, not confirmed");
  expect(list()?.querySelector("a")?.href).toBe(card("option").notes[0]!.url);
  expect(list()?.querySelector("time")?.dateTime).toBe(card("option").notes[0]!.publishedAt);
  fetchGame.mockResolvedValueOnce({ ok: false });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(list()).toBeNull();
  expect(screen.getByText(/Expected game-entry lineup/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(list()).toBeTruthy();
});
it.each([
  { ...data, enabled: false }, { ...data, status: "disabled" as const }, { ...data, game: null },
  { ...data, game: { ...game, id: 8 } }, { ...data, game: { ...game, homeTeamId: 1 } },
  { ...data, game: { ...game, date: "2027-01-03" } }, { ...data, game: { ...game, stateSource: null } },
  { ...data, game: { ...game, observedAt: "2027-01-02T21:54:59.999Z" } },
  { ...data, game: { ...game, phase: "live" as const } }, { ...data, game: { ...game, actualStart: at } },
  { ...data, game: { ...game, scheduledStart: at } },
])("requires the enabled, fresh selected team game before puck drop %#", async response => {
  await open(response);
  expect(list()).toBeNull();
});
it("expires between refreshes at puck drop, with no older claim coming back", async () => {
  await open({ ...data, game: { ...game, scheduledStart: "2027-01-02T22:00:05Z" } }, [card("option", 5), card("out", 8)]);
  expect(list()?.textContent).toContain("Questionable");
  expect(list()?.textContent).not.toContain("Out");
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(list()).toBeNull();
});
it("accepts exactly five minutes and expires one millisecond later", async () => {
  await open({ ...data, game: { ...game, observedAt: "2027-01-02T21:55:00Z" } });
  expect(list()).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(list()).toBeNull();
});

it("does not call every skater on a game unit a return", async () => {
  const unit = card("power_play", 4);
  unit.notes.push({ ...unit.notes[0]!, playerId: 456, name: "Jay North" });
  const result = await load([unit, card("out", 25)]);
  expect(result?.reports.map(n => [n.name, n.status])).toEqual([["Sam Birch", "Back"]]);
});
it("does not revive a superseded report on the old lines after a refresh failure", async () => {
  const stale = { playerId: 123, playerName: "Sam Birch", originalUrl: "https://x.com/fixturebeat/status/2", author: "fixturebeat",
    postedAt: "2027-01-02T21:30:00Z", receivedAt: "2027-01-02T21:30:00Z" };
  await open({ ...data, teams: [{ ...data.teams[0]!, gameTimeDecisionReports: [stale] }] }, [card("out", 5)]);
  expect(list()?.textContent).toContain("Out");
  fetchGame.mockRejectedValueOnce(Error("failed refresh"));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(list()).toBeNull();
  expect(screen.queryByText(/Game-time decision/)).toBeNull();
});
it("hides the old selection during a switch and on the wrong game response", async () => {
  const availability = await load();
  fetchGame.mockResolvedValue({ ok: true, json: async () => data });
  const page = render(<ProjectedLineups gameId={7} teamId={52} availability={availability} />);
  await act(async () => {});
  expect(list()).toBeTruthy();
  await act(async () => page.rerender(<ProjectedLineups gameId={8} teamId={52} availability={availability} />));
  expect(list()).toBeNull();
});
it("leaves the cue alone across a correction gap or a later tied state", async () => {
  expect(await load([{ ...card("out", 23), updated_at: "2027-01-02T22:00:00.001Z" }, card("practice")])).toBeNull();
  expect(await load([card("out", 23), { ...card("decision", 17), notes: [] }, card("practice")])).toBeNull();
});
