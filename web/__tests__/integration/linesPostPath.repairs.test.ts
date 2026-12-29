// @vitest-environment node
// Real posts of December 28, 2026 through the whole path: poller mapping and store, processor route, review sync, News job,
// News and Lines readers, on an in-memory database. One group per repaired fault.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readNewsLineupPresentation, type NewsLineupPresentation } from "lib/newsLineupPresentation";
import { drive, linesPage, type Handlers } from "./linesPostPath/drive";
import { handlers } from "./linesPostPath/handlers";
import { offlineFetch, teamId, TEN, world, type Post } from "./linesPostPath/world";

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
  return { ...of(item), card, lineup, team, rows: lineup?.rows.map(row => row.players.map(name => name!.split(" ").at(-1)).join("-")) ?? [] };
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
