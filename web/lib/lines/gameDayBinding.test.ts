import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lineTestDatabase } from "./testDatabase";
import { fixtureClaim, fixtureDecisionEvidence, fixtureGame, fixtureUnit } from "./testFixtures";
import { SINGLE_GAME_DAY, type LineClaim } from "./types";
vi.mock("./gameState", async (load) => ({ ...await load<object>(), observeLineGame: async (game: any, now: string) => {
  const phase = phases[game.id] ?? "scheduled", scheduledStart = moved[game.id] ?? game.scheduledStart;
  return { ...game, phase, scheduledStart, actualStart: null, observedAt: now, stateSource: "fixture", scheduleIdentity: `${game.id}:${scheduledStart}:${phase === "postponed" ? "PPD" : "OK"}` };
} }));
import { buildTeamDirectory } from "lib/sources/lineupSourceIngestion";
import { buildLinesCccSourceFromIftttEvent } from "lib/sources/linesCccIngestion";
import { processLineSnapshotEvidence } from "./processor";
import { reconcileEntry } from "./reconcile";

let phases: Record<number, string> = {}, moved: Record<number, string> = {};
// Real post shapes with invented wording. Ids carry the creation time, as X's do.
const idAt = (at: string) => String((BigInt(Date.parse(at)) - BigInt("1288834974657")) << BigInt(22));
const names: Array<[string, string]> = [["Kyle Connor", "L"], ["Mark Scheifele", "C"], ["Gabriel Vilardi", "R"], ["Cole Perfetti", "L"], ["Adam Lowry", "C"], ["Alex Iafallo", "L"], ["Morgan Barron", "C"], ["Nino Niederreiter", "R"],
  ["Vladislav Namestnikov", "C"], ["Josh Morrissey", "D"], ["Dylan DeMelo", "D"], ["Dylan Samberg", "D"], ["Neal Pionk", "D"]];
const people = names.map(([fullName, position], index) => ({ playerId: 100 + index, fullName, lastName: fullName.split(" ").at(-1)!, position, teamId: 52, aliases: [], onOfficialRoster: true }));
const teams = buildTeamDirectory([[52, "Winnipeg Jets", "WPG"], [21, "Colorado Avalanche", "COL"], [30, "Minnesota Wild", "MIN"]].map(([id, name, abbreviation]) => ({ id, name, abbreviation, logo: "" })) as any);
const ROWS = "Connor - Scheifele - Vilardi\nPerfetti - Lowry - Iafallo\nBarron - Namestnikov - Niederreiter\n\nMorrissey - DeMelo\nSamberg - Pionk";
const AT = "2026-11-06T23:10:00.000Z", START = "2026-11-07T01:00:00Z";
const game = (id: number, startTime: string, date: string, away = 21) => ({ id, date, startTime, homeTeamId: 52, awayTeamId: away, home: { abbreviation: "WPG" }, away: { abbreviation: away === 21 ? "COL" : "MIN" } });
const TONIGHT = game(1, START, "2026-11-06");

type Options = { at?: string; games?: any[]; author?: string; relay?: string; arrives?: string; id?: string; review?: any[]; quote?: object; db?: any; readAt?: string };
async function run(text: string, options: Options = {}) {
  const at = options.at ?? AT, author = options.author ?? "WiebesWorld", relay = options.relay ?? "GameDayLines";
  const arrives = options.arrives ?? new Date(Date.parse(at) + 120_000).toISOString(), id = options.id ?? idAt(at), games = options.games ?? [TONIGHT];
  const roster = new Map([[52, people], [21, []], [30, []]]) as any;
  const source = buildLinesCccSourceFromIftttEvent({ event: { id: "e", source: "fxtwitter", source_account: relay, username: relay, text, link_to_tweet: `https://x.com/${author}/status/${id}`, tweet_id: id, tweet_created_at: at, created_at_label: null, received_at: arrives,
    raw_payload: { provider: "fxtwitter", first_seen_at: arrives, fx: { id, author: { screen_name: author }, ...(author === relay ? {} : { reposted_by: { screen_name: relay } }), text, raw_text: { text }, ...(options.quote ? { quote: options.quote } : {}) } } } as any,
    snapshotDate: new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(at)), teams, rosterByTeam: roster, inferenceRosterByTeam: roster, inferencePublishedAt: at });
  const db = options.db ?? lineTestDatabase({ games, line_game_state_observations: [], rosters: people.map((player) => ({ playerId: player.playerId, teamId: 52, created_at: "2026-09-01T00:00:00Z", ended_at: null })),
    players: people.map((player) => ({ ...player, id: player.playerId })), lineup_player_name_aliases: [], tweet_pattern_review_items: options.review ?? [] });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(options.readAt ?? Date.parse(arrives) + 60_000));
  await processLineSnapshotEvidence(db, [source], []);
  vi.useRealTimers();
  const claims: LineClaim[] = (db.tables.line_claim_revisions ?? []).map((row: any) => row.payload);
  return { db, claims, bound: [...new Set(claims.map((claim) => claim.gameId))], entry: newest(db.tables.line_entry_revisions ?? []) };
}

// Every game's latest entry; the one with a lineup if there is one, so a refusal has to be empty everywhere.
function newest(rows: any[]) {
  const last = [...new Map(rows.map((row) => [row.payload.gameId, row.payload])).values()];
  return last.find((entry) => entry.units.length) ?? last.at(-1);
}

describe("a lineup that names no day, on the club's only game day (TJ #383)", () => {
  beforeEach(() => {
    phases = {}; moved = {};
    for (const [name, value] of Object.entries({ TWEET_PIPELINE_INTERPRETATION_ENABLED: "true", TWEET_PIPELINE_PUBLISHING_ENABLED: "true", LINES_OBSERVATIONS_ENABLED: "true" })) vi.stubEnv(name, value);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it.each([["names the opponent", `#NHLJets lines vs. Avalanche\n${ROWS}`], ["names only the club", `Jets line rushes:\n${ROWS}`], ["names a playoff round", `The Jets for Game 3 of the Western Conference Final\n${ROWS}`], ["calls it projected", `Projected Jets lines:\n${ROWS}`]])("saves it for that game when it %s, with its own source and time", async (_name, text) => {
    const { claims, entry } = await run(text);
    expect(entry).toMatchObject({ gameId: 1, teamId: 52, status: "expected" });
    expect(entry.units).toHaveLength(5);
    expect(claims[0]).toMatchObject({ gameId: 1, author: "wiebesworld", relayAccount: "gamedaylines", binding: { status: "bound" }, time: { originalPublishedAt: AT, basis: "verified_original_publication" } });
    expect(claims[0]!.decisionEvidence!.sourceReferences).toContain(SINGLE_GAME_DAY);
    expect(claims.every((claim) => claim.certainty !== "confirmed")).toBe(true);
  });

  const LINES = `Jets line rushes:\n${ROWS}`;
  it.each<[string, string, Options]>([
    ["two games that day", LINES, { games: [TONIGHT, game(2, "2026-11-06T18:00:00Z", "2026-11-06", 30)] }],
    ["no game that day", LINES, { games: [game(2, "2026-11-08T01:00:00Z", "2026-11-07")] }],
    ["another opponent", `Jets lines vs. Minnesota:\n${ROWS}`, {}],
    ["an opponent known only by hashtag", `Jets line rushes #mnwild\n${ROWS}`, {}],
    ["lines with no sign of a game", `How the Jets are lining up:\n${ROWS}`, {}],
    ["practice", `Jets practice lines:\n${ROWS}`, {}],
    ["a morning skate", `Jets line rushes at morning skate:\n${ROWS}`, { at: "2026-11-06T21:00:00.000Z" }],
    ["another weekday", `Jets line rushes for Saturday:\n${ROWS}`, {}],
    ["the last game", `Jets line rushes, same as last game:\n${ROWS}`, {}],
    ["shifts during a game", `Jets shifts in the third period:\n${ROWS}`, {}],
    ["a correction", `Correction, Jets line rushes:\n${ROWS}`, {}],
    ["a fragment", "Jets line rushes:\nConnor - Scheifele - Vilardi\nMorrissey - DeMelo", {}],
    ["a post from before the window", LINES, { at: "2026-11-06T19:55:00.000Z" }],
    ["a post after the start", LINES, { at: "2026-11-07T01:05:00.000Z" }],
    ["a post that reached us after the start", LINES, { arrives: "2026-11-07T01:01:00.000Z" }],
    ["a relay's own post", LINES, { author: "GameDayLines" }],
    ["an author nobody has reviewed", LINES, { author: "some_fan_123" }],
    ["a post that quotes another post", LINES, { quote: { id: idAt("2026-11-04T23:10:00.000Z"), author: { screen_name: "WiebesWorld" }, text: "Same group as before", raw_text: { text: "Same group as before" } } }],
    ["a retweet label for somebody else", `RT @Other: ${LINES}`, {}],
    ["an old post shared today", LINES, { id: idAt("2026-11-04T23:10:00.000Z") }],
  ])("refuses %s", async (_name, text, options) => {
    const { claims, bound, entry } = await run(text, options);
    expect(claims.length).toBeGreaterThan(0);
    expect(bound).toEqual([null]);
    expect(entry?.units ?? []).toEqual([]);
  });

  it.each(["live", "final", "postponed", "unknown"])("refuses a game that is %s", async (phase) => {
    phases = { 1: phase };
    expect((await run(LINES)).bound).toEqual([null]);
  });

  const answer = (text: string, id: string, expected: Record<string, unknown>) => [{ id: "review", tweet_id: id, quoted_tweet_id: null, metadata: { answerKey: { version: 2, verdict: "wrong", labeledAt: "2026-11-06T12:00:00Z", labeler: "TJ", tweetId: id,
    textSha256: createHash("sha256").update(text).digest("hex"), input: { text, handles: [], publishedAt: null, hasMedia: false }, parsed: {},
    expected: { type: "line_combination", category: "LINE COMBINATION", subcategory: null, players: [], forwards: [], defensePairs: [], goalies: [], extras: [], extraForwards: [], extraDefensemen: [], powerPlay: [], offPowerPlay: [], ...expected } } } }];
  it.each(["The Jets lines from the loss to the Avalanche:", "Jets line rushes, lineup from their win over the Avs:", "Jets finished the game with these lines vs. Avalanche:", "If I were coach, Jets lines vs. Avalanche:", "If I was the coach, my Jets lines vs. Avalanche:",
    "What Jets lines vs. Avalanche could look like when healthy:", "How the Jets lines might look once everyone is healthy vs. Avalanche:", "Jets alumni lines vs. Avalanche:", "Jets split-squad lines vs. Avalanche:"])("refuses lines that are not tonight's: %s", async (heading) =>
    expect((await run(`${heading}\n${ROWS}`)).bound).toEqual([null]));
  it.each(["Jets lines vs. Avalanche, same lines from the win:", "No changes to the Jets lines from the loss to the Avalanche:", "Jets lines vs. Avalanche after a loss:", "Jets lines before a win or go home Game 6:", "Jets lines in a must-win Game 7:",
    "Jets lines vs. Avalanche, with Schenn and Miller healthy scratches:", "Jets lines vs. Avalanche. Vilardi is healthy again:", "If I were to guess, Jets lines vs. Avalanche:", "Jets lines vs. Avalanche on alumni night:", "Coach Arniel's Jets lines vs. Avalanche:", "Jets lines vs. Avalanche, looking to finish the game strong:"])("still saves tonight's lines: %s", async (heading) =>
    expect((await run(`${heading}\n${ROWS}`)).bound).toEqual([1]));
  it("gives way to a person who called the post practice, and to the game a person set", async () => {
    const id = idAt(AT);
    const practice = await run(LINES, { review: answer(LINES, id, { context: "practice", game: null }) });
    expect(practice.bound).toEqual([null]);
    expect(practice.entry?.units ?? []).toEqual([]);
    const other = game(2, "2026-11-08T01:00:00Z", "2026-11-07", 30);
    const set = await run(LINES, { games: [TONIGHT, other], review: answer(LINES, id, { context: "game", game: { gameId: 2, date: "2026-11-07", opponentTeamId: 30 } }) });
    expect(set.bound).toEqual([2]);
    // The person's game is stated, not worked out: it must keep its full rank.
    expect(set.claims.some((claim) => claim.decisionEvidence!.sourceReferences.includes(SINGLE_GAME_DAY))).toBe(false);
    expect(set.claims.every((claim) => claim.decisionEvidence!.sourceReferences.some((item) => item.startsWith("trainer:")))).toBe(true);
  });

  it("keeps a match when the post is read again, before or after the start", async () => {
    const first = await run(LINES);
    expect(first.entry.units).toHaveLength(5);
    await run(LINES, { db: first.db, readAt: "2026-11-07T00:30:00Z" });
    const late = await run(LINES, { db: first.db, readAt: "2026-11-07T01:10:00Z" });
    expect(late.entry).toMatchObject({ gameId: 1 });
    expect(late.entry.units).toHaveLength(5);
  });

  it.each([["the post", LINES], ["a retweeted post", `RT @WiebesWorld: ${LINES}`]])("a person's later practice answer on %s removes a stored match, and a re-read cannot bring it back", async (_name, text) => {
    const first = await run(text);
    expect(first.entry.units).toHaveLength(5);
    first.db.tables.tweet_pattern_review_items = answer(LINES, idAt(AT), { context: "practice", game: null });
    expect((await run(text, { db: first.db, readAt: "2026-11-06T23:40:00Z" })).entry.units).toEqual([]);
    first.db.tables.tweet_pattern_review_items = [];
    expect((await run(text, { db: first.db, readAt: "2026-11-06T23:50:00Z" })).entry.units).toEqual([]);
  });

  // TJ #384. Every post below has a full lineup by a reviewed author; only the named thing is wrong with it.
  const YESTERDAY = "2026-11-05T23:10:00.000Z", LAST_NIGHT = game(3, "2026-11-06T00:00:00Z", "2026-11-05", 30), TOMORROW = game(4, "2026-11-08T00:00:00Z", "2026-11-07", 30);
  const headed = (heading: string) => `${heading}\n${ROWS}`;
  it.each<[string, string, Options]>([
    ["prior-day repost: yesterday's post, relayed today", LINES, { at: YESTERDAY, arrives: "2026-11-06T22:00:00.000Z" }],
    ["prior-day repost: the club also played yesterday", LINES, { at: YESTERDAY, arrives: "2026-11-06T22:00:00.000Z", games: [LAST_NIGHT, TONIGHT] }],
    ["prior-day repost: yesterday's id under today's time", LINES, { id: idAt(YESTERDAY) }],
    ["wrong opponent: by city", headed("Jets lines vs. Montreal:"), {}],
    ["wrong opponent: by nickname", headed("Jets lines vs. Habs:"), {}],
    ["wrong opponent: by hashtag nickname", headed("Jets lines vs. #Preds:"), {}],
    ["wrong opponent: a name we do not know", headed("Jets lines vs. the Flying Vs:"), {}],
    ["wrong opponent: away at another club", headed("Jets lines at Minnesota:"), {}],
    ["wrong opponent: the heading leads with the other club", headed("Avalanche vs. Jets line rushes:"), {}],
    ["practice: in the window on a game day", headed("Jets lines at practice:"), {}],
    ["practice: optional skate", headed("Jets optional, line rushes:"), {}],
    ["practice: French", headed("Jets, line rushes à l'entraînement:"), {}],
    ["practice: morning skate before an afternoon game", headed("Jets morning skate line rushes:"), { at: "2026-11-06T15:30:00.000Z", games: [game(1, "2026-11-06T18:00:00Z", "2026-11-06")] }],
    ["ambiguous date: a numeric date", headed("Jets lines (11/7):"), {}],
    ["ambiguous date: a month and day", headed("Jets lines for Nov. 7:"), {}],
    ["ambiguous date: a short weekday", headed("Jets lines, Sat.:"), {}],
    ["ambiguous date: tomorrow", headed("Jets lines tomorrow:"), { games: [TONIGHT, game(4, "2026-11-08T00:00:00Z", "2026-11-08", 30)] }],
    ["ambiguous date: next game", headed("Jets lines for the next game:"), {}],
    ["late retrieval: published in time, reached us at the start", LINES, { arrives: "2026-11-07T01:00:00.000Z" }],
    ["late retrieval: published in time, reached us mid-game", LINES, { arrives: "2026-11-07T01:40:00.000Z" }],
    ["late retrieval: retrieved in time, read after the start", LINES, { readAt: "2026-11-07T01:02:00Z" }],
    ["midnight: written after midnight while a West Coast game runs on", LINES, { at: "2026-11-07T05:10:00.000Z", games: [game(1, "2026-11-07T03:30:00Z", "2026-11-06"), TOMORROW] }],
    ["midnight: written late at night for an afternoon game", LINES, { at: "2026-11-07T04:40:00.000Z", games: [game(4, "2026-11-07T18:00:00Z", "2026-11-07")] }],
    ["back-to-back: written after tonight's game, for tomorrow's", LINES, { at: "2026-11-07T04:30:00.000Z", games: [game(5, "2026-11-07T00:00:00Z", "2026-11-06"), TOMORROW] }],
  ])("control, refused. %s", async (_name, text, options) => {
    phases = { 3: "final", 5: "final" };
    const { claims, bound, entry } = await run(text, options);
    expect(claims.length).toBeGreaterThan(0);
    expect(bound).toEqual([null]);
    expect(entry?.units ?? []).toEqual([]);
  });

  it.each<[string, Options, number]>([
    ["10:30 p.m. ET start, posted at 9:50 p.m. ET, already the next day in UTC", { at: "2026-11-07T02:50:00.000Z", games: [game(1, "2026-11-07T03:30:00Z", "2026-11-06")] }, 1],
    ["the first of back-to-back games", { games: [TONIGHT, TOMORROW] }, 1],
    ["the second of back-to-back games", { at: "2026-11-07T23:10:00.000Z", games: [game(5, "2026-11-07T00:00:00Z", "2026-11-06"), TOMORROW] }, 4],
    ["the day the clocks change", { at: "2026-11-01T23:10:00.000Z", games: [game(6, "2026-11-02T01:00:00Z", "2026-11-01")] }, 6],
  ])("control, matched. %s", async (_name, options, gameId) => {
    phases = { 5: "final" };
    const { bound, entry } = await run(LINES, options);
    expect(bound).toEqual([gameId]);
    expect(entry).toMatchObject({ gameId, units: expect.objectContaining({ length: 5 }) });
  });

  it.each([["to another day", "2026-11-08T01:00:00Z"], ["to an earlier start that has passed", "2026-11-06T22:00:00Z"], ["later than the window", "2026-11-07T04:30:00Z"]])("refuses a game moved %s", async (_name, start) => {
    moved = { 1: start };
    expect((await run(LINES)).bound).toEqual([null]);
  });

  it("drops the lineup when a matched game is then postponed", async () => {
    const first = await run(LINES);
    expect(first.entry.units).toHaveLength(5);
    phases = { 1: "postponed" };
    expect((await run(LINES, { db: first.db, readAt: "2026-11-06T23:40:00Z" })).entry.units).toEqual([]);
  });

  it("stores the three times separately, and never a late retrieval in the pregame lineup", async () => {
    const [claim] = (await run(LINES, { readAt: "2026-11-06T23:20:00Z" })).claims;
    expect(claim!.time).toMatchObject({ originalPublishedAt: AT, ingestedAt: "2026-11-06T23:12:00.000Z" });
    expect(Date.parse(claim!.time.interpretedAt)).toBeGreaterThan(Date.parse(claim!.time.ingestedAt));
    const late = await run(LINES, { arrives: "2026-11-07T01:20:00.000Z" });
    expect(late.claims[0]!.time).toMatchObject({ originalPublishedAt: AT, ingestedAt: "2026-11-07T01:20:00.000Z" });
    expect(late.entry?.units ?? []).toEqual([]);
  });

  // A row the reader had to hold a place for, because it could not count it as a line or a pair, refuses the match.
  const dotted = (rows: string[]) => `Jets warmup lines:\n${rows.join("\n")}`;
  const FORWARDS = ["Connor. Scheifele. Vilardi.", "Perfetti. Lowry. Iafallo.", "Barron. Namestnikov. Niederreiter."], PAIRS = ["Morrissey. DeMelo.", "Samberg. Pionk."];
  it.each([["first line", ["Ehlers. MS55. Laine.", ...FORWARDS, ...PAIRS]], ["middle line", [FORWARDS[0]!, "Ehlers. MS55. Laine.", ...FORWARDS.slice(1), ...PAIRS]], ["first pair", [...FORWARDS, "JM44. Schenn.", ...PAIRS]]])("refuses a lineup with an unread row the reader could not count: %s", async (_name, rows) => {
    expect((await run(dotted(rows))).bound).toEqual([null]);
  });
  it("saves the same style with its printed numbers when every row is read, whatever else the post says", async () => {
    const { entry } = await run(`Jets warmup lines\nper the team:\n${[...FORWARDS, ...PAIRS].join("\n")}\nHellebuyck starts.\n7pm on the radio`);
    expect(entry.units.filter((unit: any) => unit.unit.situation === "es_forward").map((unit: any) => [unit.unit.number, unit.unit.players[0].name])).toEqual([[1, "Kyle Connor"], [2, "Cole Perfetti"], [3, "Morgan Barron"]]);
  });
  it("refuses an unread pair the reader would have counted as a fifth line", async () => {
    expect((await run(`Jets warmup lines:\nConnor - Scheifele - Vilardi\nPerfetti - Lowry - Iafallo\nBarron - Namestnikov - Niederreiter\nNobody - Elsewhere\nMorrissey - DeMelo\nSamberg - Pionk`)).bound).toEqual([null]);
  });
  it("keeps a lineup that shows a gap where a row was not read", async () => {
    const { entry } = await run(`Jets warmup lines:\nConnor - Scheifele - Vilardi\nEhlers - Nobody - Laine\nPerfetti - Lowry - Iafallo\nBarron - Namestnikov - Niederreiter\nMorrissey - DeMelo\nSamberg - Pionk`);
    expect(entry?.units.filter((unit: any) => unit.unit.situation === "es_forward").map((unit: any) => unit.unit.number)).toEqual([1, 3, 4]);
  });

  it("leaves a post that says tonight to the existing rule", async () => {
    const { claims } = await run(`Jets lines tonight vs. Avalanche:\n${ROWS}`);
    expect(claims[0]!.gameId).toBe(1);
    expect(claims.some((claim) => claim.decisionEvidence?.sourceReferences.includes(SINGLE_GAME_DAY))).toBe(false);
  });
});

describe("a worked-out game never outranks a stated one", () => {
  const now = "2026-10-01T22:50:00Z", before = { ...fixtureGame, phase: "scheduled" as const, actualStart: null, observedAt: now };
  const evidence = fixtureDecisionEvidence("Lightning lines");
  const late = { originalPublishedAt: "2026-10-01T22:45:00Z", effectiveAt: "2026-10-01T22:45:00Z", ingestedAt: "2026-10-01T22:46:00Z", interpretedAt: "2026-10-01T22:47:00Z" };
  const workedOut = (more: Partial<LineClaim> = {}) => { const base = fixtureClaim("worked-out"); return { ...base, authority: 3, unit: fixtureUnit(["Guentzel", "Point", "Hagel"]), time: { ...base.time, ...late }, context: "warmup" as const, decisionEvidence: { ...evidence, sourceReferences: [...evidence.sourceReferences, SINGLE_GAME_DAY] }, ...more }; };
  const select = (claims: LineClaim[]) => reconcileEntry({ game: before, teamId: 14, claims, previous: null, now });

  it.each([["a projected lineup", { context: "projected" as const, certainty: "projected" as const, authority: 1 }], ["a lineup of equal rank", { context: "warmup" as const, authority: 3 }],
    ["a confirmed lineup", { context: "game" as const, certainty: "confirmed" as const, confirmationEvidence: ["fixture"], authority: 2 }]])("keeps %s, without a conflict", (_name, more) => {
    const stated = fixtureClaim("stated", { unit: fixtureUnit(["Kucherov", "Point", "Mikheyev"]), ...more });
    const entry = select([stated, workedOut()]);
    expect(entry.conflicts).toEqual([]);
    expect(entry.units.map((unit) => unit.claims.map((claim) => claim.id))).toEqual([["stated"]]);
  });

  it("drops a worked-out line that would put a player on two lines, and keeps the others", () => {
    const ids = ["Kucherov", "Point", "Hagel", "Guentzel", "Mikheyev", "Cirelli", "Goncalves", "Girgensons", "Gourde", "Bjorkstrand"];
    const unit = (number: number, players: string[]) => ({ ...fixtureUnit(players), number, players: players.map((name) => ({ playerId: ids.indexOf(name) + 1, name })) });
    const line = (id: string, number: number, players: string[], more: Partial<LineClaim> = {}) => ({ ...workedOut({ unit: unit(number, players), ...more }), id });
    const stated = fixtureClaim("stated", { unit: unit(1, ["Kucherov", "Point", "Hagel"]) });
    const entry = select([stated, line("one", 1, ["Guentzel", "Point", "Mikheyev"]), line("two", 2, ["Kucherov", "Cirelli", "Goncalves"]), line("three", 3, ["Girgensons", "Gourde", "Bjorkstrand"])]);
    expect(entry.units.map((unit) => unit.claims[0]!.id)).toEqual(["stated", "three"]);
    // Two worked-out posts that disagree about a player: neither line is shown.
    const two = select([line("a", 1, ["Guentzel", "Point", "Hagel"]), line("b", 2, ["Hagel", "Cirelli", "Goncalves"], { context: "game" })]);
    expect(two.units).toEqual([]);
    expect(two.conflicts.flatMap((conflict) => conflict.claimIds).sort()).toEqual(["a", "b"]);
  });

  it("fills a line nothing else covers", () => {
    expect(select([workedOut()]).units.map((unit) => unit.claims[0]!.id)).toEqual(["worked-out"]);
  });
});
