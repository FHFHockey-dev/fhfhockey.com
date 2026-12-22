// @vitest-environment node
// Task 1.0: the fixture season, the rebuild-from-empty reference (PRD E-1, E-2) and what each mutation must change (E-3).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENT_DATES, GAMES, LAST_SERVED, PLAYERS, REDATED_GAME, seedFixtureSeason, SEASON, teamOf } from "./__fixtures__/fixtureSeason";
import { hasLocalPostgres, startCluster, type LocalCluster, type LocalDatabase } from "./__fixtures__/localDatabase";
import { assertLoopback, loadProducer } from "./__fixtures__/producer";
import { comparePairs, NO_DIFFERENCE, readPair, readPairs, rebuildFromEmpty, type PairSnapshot } from "./__fixtures__/reference";
import { startRestShim, type RestShim } from "./__fixtures__/restShim";
import { INPUT_SCENARIOS, INSERTED_TEAM_GAME, TWENTY_ONE_BACK } from "./__fixtures__/scenarios";

describe("the production tripwire", () => {
  it("refuses anything but a loopback URL before the producer is imported", async () => {
    for (const url of [undefined, "", "https://example.supabase.co", "http://10.0.0.4:54321", "http://127.0.0.1.example.com"]) {
      expect(() => assertLoopback(url)).toThrow(/loopback/);
    }
    await expect(loadProducer("https://example.supabase.co")).rejects.toThrow(/loopback/);
    expect(() => assertLoopback("http://127.0.0.1:5000")).not.toThrow();
  });
});

describe.skipIf(!hasLocalPostgres)("the offline equivalence fixture", () => {
  let cluster: LocalCluster, db: LocalDatabase, shim: RestShim;
  let producer: Awaited<ReturnType<typeof loadProducer>>;
  let reference: PairSnapshot;

  beforeAll(async () => {
    cluster = await startCluster();
    db = await cluster.database({ catchup: false });
    await seedFixtureSeason(db.owner);
    shim = await startRestShim(db);
    producer = await loadProducer(shim.url);
    await rebuildFromEmpty(producer, db.owner);
    reference = await readPairs(db.owner);
  }, 400_000);
  afterAll(async () => { await shim?.close(); await cluster?.stop(); });

  it("holds the players and games PRD E-2 asks for", async () => {
    const { rows } = await db.owner.query(`select player_id::int as player, count(*)::int as games, count(distinct team_id)::int as teams
      from public.rolling_player_game_metrics where season = $1 and strength_state = 'all' group by 1`, [SEASON]);
    expect(rows).toHaveLength(25);
    expect(rows.find((row) => row.player === PLAYERS.ironman)!.games).toBeGreaterThanOrEqual(22);
    expect(rows.find((row) => row.player === PLAYERS.traded)!.teams).toBe(2);
    const strengths = await db.owner.query("select count(distinct strength_state)::int as n from public.rolling_player_game_metrics where season = $1", [SEASON]);
    expect(strengths.rows[0].n).toBe(5);
    const missing = await db.owner.query("select count(*)::int as n from public.wgo_skater_stats w where player_id = $1 and season_id = $2 and not exists (select 1 from public.nst_gamelog_5v5_counts c where c.player_id = w.player_id and c.date_scraped = w.date)", [PLAYERS.missingFiveOnFive, SEASON]);
    expect(missing.rows[0].n).toBeGreaterThan(3);
    expect(GAMES.find((game) => game.id === REDATED_GAME)!.date).toBe("2026-10-24");
    expect(CURRENT_DATES.filter((date) => date > LAST_SERVED)).toHaveLength(2);
  });

  it("rebuilds to the same keys and content every time, with whole pairs on one stamp", async () => {
    expect([...reference.values()].every((pair) => pair.metrics && pair.support && pair.metricsStamp === pair.supportStamp)).toBe(true);
    await rebuildFromEmpty(producer, db.owner);
    expect(comparePairs(await readPairs(db.owner), reference)).toEqual(NO_DIFFERENCE);
  }, 180_000);

  it("a correction 21 appearances back moves season, three-year and career fields and leaves Latest-20 alone", async () => {
    const before = await readPair(db.owner, PLAYERS.ironman, CURRENT_DATES.at(-1)!, "all");
    await INPUT_SCENARIOS.find((scenario) => scenario.id === 9)!.mutate(db.owner);
    await rebuildFromEmpty(producer, db.owner);
    const after = await readPair(db.owner, PLAYERS.ironman, CURRENT_DATES.at(-1)!, "all");
    const changed = Object.keys(after).filter((key) => key !== "windowCountSupport" && JSON.stringify(after[key]) !== JSON.stringify(before[key]));
    for (const suffix of ["season", "3ya", "career"]) expect(changed.some((key) => key.startsWith("hits") && key.endsWith(suffix)), suffix).toBe(true);
    expect(changed.filter((key) => /last(3|5|10|20)$/.test(key))).toEqual([]);
    const difference = comparePairs(await readPairs(db.owner), reference);
    expect({ ...difference, different: [] }).toEqual(NO_DIFFERENCE);
    // Forward only, from the corrected date, and only this player.
    expect(difference.different.every((key) => key.startsWith(`${PLAYERS.ironman}|`) && key.split("|")[1] >= TWENTY_ONE_BACK.date)).toBe(true);
    await db.owner.query("update public.nst_gamelog_as_counts set hits = hits - 7 where player_id = $1 and date_scraped = $2", [TWENTY_ONE_BACK.player, TWENTY_ONE_BACK.date]);
  }, 180_000);

  it("a team-game insertion with no player row changes availability for both teams' players from that date on", async () => {
    await INPUT_SCENARIOS.find((scenario) => scenario.id === 8)!.mutate(db.owner);
    await rebuildFromEmpty(producer, db.owner);
    const difference = comparePairs(await readPairs(db.owner), reference);
    expect({ ...difference, different: [] }).toEqual(NO_DIFFERENCE);
    const players = new Set(difference.different.map((key) => Number(key.split("|")[0])));
    const expected = PLAYERS.all.filter((player) => [10, 6].includes(teamOf(player, INSERTED_TEAM_GAME.date)));
    expect(expected.every((player) => players.has(player))).toBe(true);
    expect(difference.different.every((key) => key.split("|")[1] >= INSERTED_TEAM_GAME.date), "nothing before the inserted game changes").toBe(true);
    await db.owner.query("delete from public.games where id = $1", [INSERTED_TEAM_GAME.id]);
  }, 180_000);
});
