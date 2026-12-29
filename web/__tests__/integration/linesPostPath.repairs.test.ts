// @vitest-environment node
// Real posts of December 28, 2026 through the whole path: poller mapping and store, processor route, review sync, News job,
// News and Lines readers, on an in-memory database. One group per repaired fault.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readNewsLineupPresentation, type NewsLineupPresentation } from "lib/newsLineupPresentation";
import { drive, linesPage, type Handlers } from "./linesPostPath/drive";
import { handlers } from "./linesPostPath/handlers";
import { offlineFetch, PLAYERS, playerId, SEASON, teamId, TEN, world, type Post } from "./linesPostPath/world";

let h: Handlers;
beforeAll(async () => { h = await handlers(); });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const name of ["TWEET_PIPELINE_INTERPRETATION", "TWEET_PIPELINE_PUBLISHING", "LINES_OBSERVATIONS", "LINES_ENTRY_SERVING", "LINES_PP_CARRY_FORWARD"]) {
    vi.stubEnv(`${name}_ENABLED`, "true");
  }
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function run(no: number, change: Partial<Post> = {}, touch: (tables: Record<string, any[]>) => void = () => {}, start = world()) {
  const item: Post = { ...TEN.find(post => post.no === no)!, ...change };
  vi.stubGlobal("fetch", offlineFetch([item]));
  const { db, of } = await drive([item], h, start);
  touch(db.tables);
  const [card = null] = await h.fetchNews({ supabase: db, status: "published", limit: 1 });
  const lineup: NewsLineupPresentation | null = card && readNewsLineupPresentation({ metadata: card.metadata, subcategory: card.subcategory, teamId: card.team_id, sourceUrl: card.source_url,
    reportedUnboundPP: card.reported_unbound_pp, reportedInGamePP: card.reported_in_game_pp });
  const team = (await linesPage(h, teamId(item.team))).body.teams.find((entry: any) => entry.teamId === teamId(item.team));
  return { ...of(item), review: db.tables.tweet_pattern_review_items!.find(row => row.tweet_id === item.originalId)!, db, card, lineup, team, rows: lineup?.rows.map(row => row.players.map(name => name!.split(" ").at(-1)).join("-")) ?? [] };
}

describe("lines beside a row without a number", () => {
  const lines = ["Huberdeau-Pospisil-Gridin", "Farabee-Frost-Suniev", "Sharangovich-Backlund-Coronato", "Strome-Castagna-Klapka"];
  const post = (forwards: string[]) => ({ body: `#Flames practice lines:\n\n${forwards.join("\n")}\n\nMiddleton-Nemec\nHanley-Whitecloud\nKuznetsov-Parekh` });
  const forwards = async (rows: string[]) => {
    const { lineup } = await run(6, post(rows));
    return { rows: lineup!.rows.filter(row => row.kind === "forward").map(row => `${row.label} ${row.players.map(name => name!.split(" ").at(-1)).join("-")}`), notice: lineup!.notice };
  };
  it("shows all four beside an extra pair printed after them", async () => {
    const shown = await forwards([...lines, "Othmann-Tsyplakov"]);
    expect(shown.rows).toEqual(lines.map((line, index) => `F${index + 1} ${line}`));
    expect(shown.notice).toMatch(/^Partial snapshot/);
  });
  it("keeps lines 1 to 3 when line 4 lost a name", async () => {
    expect((await forwards([...lines.slice(0, 3), "Strome-Castagna"])).rows).toEqual(lines.slice(0, 3).map((line, index) => `F${index + 1} ${line}`));
  });
  // The lines below it would carry a number too low: nothing is shown rather than line 3 as "F2".
  it.each<[string, string[]]>([
    ["line 1 lost a name", ["Huberdeau-Pospisil", ...lines.slice(1)]],
    ["line 2 lost a name", [lines[0]!, "Farabee-Frost", ...lines.slice(2)]],
    ["line 2 lost a name and an extra pair follows", [lines[0]!, "Farabee-Frost", ...lines.slice(2), "Othmann-Tsyplakov"]],
    ["an extra pair stands before the lines", ["Othmann-Tsyplakov", ...lines]],
  ])("shows no forward line when %s", async (_why, rows) => {
    expect((await forwards(rows)).rows).toEqual([]);
  });
});

describe("a power play from a repost", () => {
  const units = ["Karlsson-Crosby-Malkin-Rust-Novak", "Letang-Kindel-McGroarty-Soderblom-Koivunen"];
  it("shows both units on News, as Lines does, without claiming a session", async () => {
    const { rows, lineup, team } = await run(7);
    expect(team.feed).toHaveLength(1);
    expect(rows).toEqual(units);
    expect(lineup).toMatchObject({ context: "Session unspecified · reported", notice: null });
  });
  it.each<[string, (review: any) => void]>([
    ["credits another author", review => { review.review_text = review.raw_text = review.raw_text.replace("@PensInsideScoop", "@SomebodyElse"); }],
    ["differs from the original by a name", review => { review.review_text = review.raw_text = review.raw_text.replace("Rust", "Dewar"); }],
    ["was changed in the review", review => { review.review_text = `${review.raw_text} (corrected)`; }],
  ])("stays without units when the stored text %s", async (_why, change) => {
    const { card, rows } = await run(7, {}, tables => change(tables.tweet_pattern_review_items![0]));
    expect(card).not.toBeNull();
    expect(rows).toEqual([]);
  });
});

const withPlayers = (more: Array<Omit<(typeof PLAYERS)[number], "team_id"> & { team_id: number }>) => {
  const players = [...PLAYERS, ...more] as typeof PLAYERS;
  return world({ players, rosters: players.map(player => ({ playerId: player.id, teamId: player.team_id, seasonId: SEASON, is_current: true,
    created_at: "2026-10-01T12:00:00.000Z", ended_at: null, official_seen_at: "2026-12-28T08:00:00.000Z" })) });
};

describe("a skater who \"remains out\"", () => {
  const club = " #ALLCAPS", kyrou = "Jordan Kyrou (upper body)", id = playerId("Jordan Kyrou");
  const label = expect.objectContaining({ category: "INJURY", subcategory: "OUT", playerIds: [id], playerNames: ["Jordan Kyrou"] });
  it("is published from the real Washington post, and nobody else in it gets a mark", async () => {
    const { card, review, db } = await run(4);
    expect(card).toMatchObject({ team_abbreviation: "WSH", category: "INJURY", subcategory: "OUT", source_account: "@TomGulittiNHL" });
    expect(card!.players.map((player: any) => player.player_name)).toEqual(["Jordan Kyrou"]);
    // The label on the review row can become a roster event once a person has reviewed it: only the confirmed player, only "out".
    expect(review.review_assignments).toEqual([label]);
    expect(review.review_status).toBe("pending");
    expect(db.tables.forge_roster_events ?? []).toEqual([]);
  });
  it.each(["remains out", "is still out"])("is published with \"%s\"", async words => {
    const { card, review } = await run(4, { body: `${kyrou} ${words}.${club}` });
    expect(card).toMatchObject({ category: "INJURY", subcategory: "OUT" });
    expect(review.review_assignments).toEqual([label]);
  });
  it.each(["remains out tonight.", "is still out for tonight's game.", "remains out indefinitely.", "remains out of the lineup.", "is still out with an upper body injury."])("is published with \"%s\"", async words => {
    expect((await run(4, { body: `${kyrou} ${words}${club}` })).card).toMatchObject({ category: "INJURY", subcategory: "OUT" });
  });
  // AC's five sentences, and two more: none of them reports an absence for now.
  it.each(["is still out on the ice working on his shot.", "is still out there shooting pucks after practice.", "still out here with the skills coach.", "was still out last week.", "no longer remains out.", "is still out for warmups.", "still out of sync."])("gets no card from this entry with \"%s\"", async words => {
    const { stored, card, review } = await run(4, { body: `${kyrou} ${words}${club}` });
    expect(stored?.card_status ?? "draft").toBe("draft");
    expect(card).toBeNull();
    expect(JSON.stringify(review.review_assignments)).not.toContain('"OUT"');
  });
  it("leaves every post from before the go-live as it was, also in later runs", async () => {
    h.remainsOutSince("2026-12-28T16:17:00.001Z");
    try {
      const { stored, card, review } = await run(4);
      expect(stored).toMatchObject({ card_status: "draft", subcategory: "INJURY TYPE" });
      expect(card).toBeNull();
      expect(review.review_assignments).toMatchObject([{ subcategory: "INJURY TYPE" }]);
      h.remainsOutSince("2026-12-28T16:17:00.000Z");
      expect((await run(4)).card).toMatchObject({ subcategory: "OUT" });
    } finally { h.remainsOutSince("2026-12-28T00:00:00.000Z"); }
  });
  it("has a real start that is a valid time after the drafts of December", async () => {
    const { REMAINS_OUT_SINCE } = await vi.importActual<typeof import("lib/sources/remainsOutStart")>("lib/sources/remainsOutStart");
    expect(Date.parse(REMAINS_OUT_SINCE)).toBeGreaterThan(Date.parse("2026-12-29T00:00:00Z"));
  });
  const goalie = { id: 9_800_020, fullName: "Max Example", lastName: "Example", position: "G", team_id: teamId("WSH") };
  const unknown = { ...goalie, id: 9_800_021, fullName: "Sam Nobody", lastName: "Nobody", position: null as unknown as string };
  it.each([
    ["a goalie", `Max Example remains out.${club}`],
    ["a player without a position", `Sam Nobody remains out.${club}`],
    ["a skater and a goalie", `${kyrou} remains out. Max Example remains out.${club}`],
    ["a tentative report", `${kyrou} remains out if he can't practice.${club}`],
  ])("gets no card from this entry: %s", async (_who, body) => {
    const { card, review } = await run(4, { body }, undefined, withPlayers([goalie, unknown]));
    expect(card).toBeNull();
    expect(JSON.stringify(review.review_assignments)).not.toContain('"OUT"');
  });
  it("gets no card when the reader has the club only from the player's name", async () => {
    const { snapshot, card, review } = await run(4, { body: "Jordan Kyrou is still out.", by: "FixtureReporter" });
    expect(snapshot).toMatchObject({ team_id: teamId("WSH"), metadata: { intakeRosterEvidence: { clubFromFullNames: true } } });
    expect(card).toBeNull();
    expect(review.review_assignments ?? []).toEqual([]);
  });
  it("takes the club as every other \"out\" does, here from the checked reporter", async () => {
    for (const words of ["is ruled out", "remains out"]) expect((await run(4, { body: `${kyrou} ${words}.` })).card).toMatchObject({ team_abbreviation: "WSH", subcategory: "OUT" });
  });
  it("leaves a post classed as a goalie report as it is", async () => {
    const { snapshot, card, review } = await run(4, { body: `Capitals Starting Goalie: to be announced. ${kyrou} remains out.${club}` }, undefined, withPlayers([goalie]));
    expect(snapshot!.classification).toBe("goalie_start");
    expect(card).toBeNull();
    expect(JSON.stringify(review.review_assignments)).not.toContain('"OUT"');
  });
  it("doesn't turn a lineup into an injury card", async () => {
    const { card, lineup } = await run(8, { body: `${TEN[7]!.body}\n\nTyler Bertuzzi remains out.` });
    expect(card).toMatchObject({ category: "LINE COMBINATION", subcategory: "PRACTICE LINES" });
    expect(lineup!.rows.length).toBeGreaterThan(5);
  });
});
