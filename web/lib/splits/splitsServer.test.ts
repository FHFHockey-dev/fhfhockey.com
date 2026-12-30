import { afterEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  goalieRows: [] as Record<string, unknown>[],
  outcomes: [] as { gameId: number; outcome: string }[],
}));
afterEach(() => { fixtures.outcomes = []; });
vi.mock("lib/supabase/server", () => ({ default: {
  from(table: string) {
    if (!["goaliesGameStats", "gameOutcomes"].includes(table)) throw new Error(`Unexpected table ${table}`);
    const query = { select: () => query, in: () => query, eq: () => query, order: () => query,
      range: async () => ({ data: table === "goaliesGameStats" ? fixtures.goalieRows : fixtures.outcomes, error: null }) };
    return query;
  },
} }));

import {
  aggregateSplitGoalieGames,
  buildGoalieRows,
  buildLandingGoalieLeaders,
  creditedStartersByGame,
  leagueSavePctFromOfficialLogs,
} from "./splitsServer";

const goalieRow = (playerId: number, gameId: number, saves: number, shots: number, toi: string) => ({
  playerId,
  gameId,
  goalsAgainst: shots - saves,
  saveShotsAgainst: `${saves}/${shots}`,
  toi,
});

const log = (goalieId: number, gameId: number, started: number, saves: number, shots: number) => ({
  goalie_id: goalieId,
  game_id: gameId,
  team_abbreviation: "NJD",
  opponent_team_abbrev: "NYI",
  games_played: 1,
  games_started: started,
  saves,
  shots_against: shots,
});

describe("Splits goalie Quality Starts (decision 40)", () => {
  it("pools the league average over regular-season official appearances", () => {
    const savePct = leagueSavePctFromOfficialLogs({
      logs: [log(1, 1, 1, 9, 10), log(2, 2, 1, 89, 100), log(3, 3, 1, 0, 50)],
      regularSeasonGameIds: new Set([1, 2]),
    });
    // 98/110, not .90 and .89 averaged, and the preseason game 3 is excluded.
    expect(savePct).toBeCloseTo(98 / 110, 12);
  });

  it("uses Vollman's league-average rule instead of a fixed .910", () => {
    // 27/30 = .900 with 3 GA: below the old .910 threshold, above a .890
    // league average, so Vollman credits a Quality Start (old rule: 0).
    const result = aggregateSplitGoalieGames({
      rowsByGame: new Map([[1, [goalieRow(1, 1, 27, 30, "60:00")]]]),
      creditedStartersByGame: creditedStartersByGame([log(1, 1, 1, 27, 30)]),
      outcomeByGameId: new Map([[1, "WIN"]]),
      leagueSavePct: 0.89,
    });
    expect(result.get(1)).toMatchObject({ gamesStarted: 1, qualityStarts: 1, wins: 1, qualityStartsUnavailable: false });
  });

  it("credits the official starter, not the goalie with the longest TOI", () => {
    // The starter was pulled after 12 minutes; the reliever played 48. The old
    // longest-TOI rule gave the reliever the start, the QS and the win.
    const result = aggregateSplitGoalieGames({
      rowsByGame: new Map([[1, [goalieRow(1, 1, 5, 9, "12:00"), goalieRow(2, 1, 20, 20, "48:00")]]]),
      creditedStartersByGame: creditedStartersByGame([log(1, 1, 1, 5, 9), log(2, 1, 0, 20, 20)]),
      outcomeByGameId: new Map([[1, "WIN"]]),
      leagueSavePct: 0.9,
    });
    expect(result.get(1)).toMatchObject({ gamesStarted: 1, qualityStarts: 0, wins: 1 });
    expect(result.get(2)).toMatchObject({ gamesPlayed: 1, gamesStarted: 0, qualityStarts: 0, wins: 0 });
  });

  it("leaves QS unavailable without a credited starter or a league average", () => {
    const noStarter = aggregateSplitGoalieGames({
      rowsByGame: new Map([[1, [goalieRow(1, 1, 30, 30, "60:00")]]]),
      creditedStartersByGame: new Map(),
      outcomeByGameId: new Map([[1, "WIN"]]),
      leagueSavePct: 0.9,
    });
    expect(noStarter.get(1)).toMatchObject({ gamesStarted: 0, wins: 0, qualityStartsUnavailable: true });

    const noLeague = aggregateSplitGoalieGames({
      rowsByGame: new Map([[1, [goalieRow(1, 1, 30, 30, "60:00")]]]),
      creditedStartersByGame: creditedStartersByGame([log(1, 1, 1, 30, 30)]),
      outcomeByGameId: new Map(),
      leagueSavePct: null,
    });
    expect(noLeague.get(1)).toMatchObject({ gamesStarted: 1, qualityStarts: 0, qualityStartsUnavailable: true });
  });
});


describe("Splits nullable goalie source coverage", () => {
  const player = { playerId: 1, playerName: "Fixture goalie", teamId: 1, positionCode: "G" };
  const games = [1, 2].map(id => ({ id, homeTeamId: 1, awayTeamId: 2, type: 2 }));
  const row = (id: number, saveShotsAgainst: string | null, goalsAgainst: number, toi: string | null) =>
    ({ playerId: 1, gameId: id, saveShotsAgainst, goalsAgainst, toi });
  const build = async (
    rows: ReturnType<typeof row>[],
    officialLogs: Parameters<typeof buildGoalieRows>[0]["officialLogs"] = [
      log(1, 1, 1, 20, 22), log(1, 2, 1, 10, 11),
    ]
  ) => {
    fixtures.goalieRows = rows;
    const roster = await buildGoalieRows({ teamId: 1, opponentTeamId: 2, games, rosterPlayers: [player], officialLogs });
    const landing = buildLandingGoalieLeaders({ goalieRows: rows, officialLogs, gamesById: new Map(games.map(g => [g.id, g])),
      playerDirectory: { byPlayerId: new Map([[1, player]]), byTeamId: new Map([[1, [player]]]) } });
    return { roster: roster[0], landing: landing[0] };
  };

  it("keeps measured zero shots and positive-clock all-zero appearances known", async () => {
    const result = await build([row(1, "20/22", 2, "60:00"), row(2, "0/0", 0, "60:00")]);
    expect(result.roster).toMatchObject({ gamesPlayed: 2, shotsAgainst: 22, goalsAllowed: 2, savePct: 0.909, goalsAllowedAverage: 1 });
    expect(result.landing).toMatchObject({ gamesPlayed: 2, shotsAgainst: 22, goalsAgainst: 2, savePct: 0.909 });
    const zero = await build([row(1, "0/0", 0, "60:00")], [log(1, 1, 1, 0, 0)]);
    expect(zero.roster).toMatchObject({ gamesPlayed: 1, shotsAgainst: 0, goalsAllowed: 0, goalsAllowedAverage: 0, savePct: null });
  });

  it.each([null, "bad", "25/20"])("withholds incomplete ratio totals without discarding known goals and clocks: %s", async ratio => {
    const result = await build([row(1, "20/22", 2, "60:00"), row(2, ratio, 1, "60:00")]);
    expect(result.roster).toMatchObject({ gamesPlayed: 2, shotsAgainst: null, savePct: null,
      goalsAllowed: 3, goalsAllowedAverage: 1.5, qualityStarts: null, qualityStartsPct: null });
    expect(result.landing).toMatchObject({ gamesPlayed: 2, shotsAgainst: null, savePct: null, goalsAgainst: 3 });
  });

  it("retains a proven appearance with unknown clock, keeping the GAA denominator unknown", async () => {
    const result = await build([row(1, "20/22", 2, "60:00"), row(2, "10/11", 1, null)]);
    expect(result.roster).toMatchObject({ gamesPlayed: 2, gamesStarted: 2, shotsAgainst: 33,
      savePct: 0.909, goalsAllowed: 3, goalsAllowedAverage: null });
    expect(result.landing).toMatchObject({ gamesPlayed: 2, shotsAgainst: 33, goalsAgainst: 3 });
  });

  it("uses existing official appearance evidence for an otherwise unknown zero-event row", async () => {
    const result = await build([row(2, null, 0, null)], [log(1, 2, 1, 0, 0)]);
    expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, shotsAgainst: null, goalsAllowedAverage: null });
    expect(result.landing).toMatchObject({ gamesPlayed: 1, shotsAgainst: null });
  });

  it("does not count unproved participation as zero or an appearance", async () => {
    const result = await build([row(1, null, 0, null)], []);
    expect(result.roster).toMatchObject({ gamesPlayed: null, shotsAgainst: null, qualityStarts: null });
    expect(result.roster.identityIncomplete).toBe(true);
    expect(result.landing).toBeUndefined();
    const backup = await build([row(1, "0/0", 0, "00:00")], []);
    expect(backup.roster).toMatchObject({ gamesPlayed: 0, shotsAgainst: 0, goalsAllowed: 0 });
    expect(backup.landing).toBeUndefined();
  });

  it("preserves a measured penalty-shot appearance with a zero-duration clock", async () => {
    const box = row(1, "0/1", 1, "00:00");
    const unknown = await build([box], []);
    expect(unknown.roster).toMatchObject({ identityIncomplete: true, gamesPlayed: null, savePct: null });
    expect(unknown.landing).toBeUndefined();
    const result = await build([box], [log(1, 1, 0, 0, 1)]);
    expect(result.roster).toMatchObject({ gamesPlayed: 1, shotsAgainst: 1, goalsAllowed: 1, savePct: 0, goalsAllowedAverage: null });
    expect(result.landing).toMatchObject({ gamesPlayed: 1, shotsAgainst: 1, savePct: 0 });
  });

  it("keeps both complete box scores in the matchup", async () => {
    const result = await build([row(1, "20/20", 0, "60:00"), row(2, "15/20", 5, "60:00")],
      [log(1, 1, 1, 20, 20), log(1, 2, 1, 15, 20)]);
    expect(result.roster).toMatchObject({ gamesPlayed: 2, gamesStarted: 2, shotsAgainst: 40,
      goalsAllowed: 5, savePct: 0.875, goalsAllowedAverage: 2.5, qualityStartsPct: 0.5 });
    expect(result.roster.missingBoxScores).toBeUndefined();
    expect(result.landing).toMatchObject({ gamesPlayed: 2, shotsAgainst: 40, savePct: 0.875 });
  });

  it.each([0, 1])("withholds both counts for unknown participation alongside a missing box with start %i", async started => {
    const uncertain = { ...log(1, 1, 0, 0, 0), games_played: null, games_started: null };
    const missing = log(1, 2, started, 10, 11);
    const { roster } = await build([row(1, null, 0, null)], [uncertain, missing]);
    expect(roster).toMatchObject({ gamesPlayed: null, gamesStarted: null, missingBoxScores: 1 });
    expect(roster.identityIncomplete).toBeUndefined();

    const absent = await build([row(1, "0/0", 0, "00:00")], [uncertain, missing]);
    expect(absent.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: started, missingBoxScores: 1 });
  });

  it("retains both coverage warnings when a third game has unknown participation", async () => {
    fixtures.goalieRows = [row(3, null, 0, null)];
    const [roster] = await buildGoalieRows({
      teamId: 1, opponentTeamId: 2, rosterPlayers: [player], games: [...games, { ...games[0], id: 3 }],
      officialLogs: [
        log(1, 1, 1, 12, 13),
        { ...log(1, 2, 1, 11, 11), team_abbreviation: null },
        { ...log(1, 3, 0, 0, 0), games_played: null, games_started: null },
      ],
    });
    expect(roster).toMatchObject({ gamesPlayed: null, gamesStarted: null, missingBoxScores: 1, identityIncomplete: true });
  });

  it.each([1, 2])("withholds totals for a matchup with %i missing box scores", async count => {
    const result = await build(count === 1 ? [row(1, "20/20", 0, "60:00")] : [],
      [log(1, 1, 1, 20, 20), log(1, 2, 1, 15, 20)]);
    expect(result.roster).toMatchObject({ missingBoxScores: count, gamesPlayed: 2, gamesStarted: 2,
      wins: null, losses: null, otl: null, goalsAllowed: null, shotsAgainst: null, savePct: null,
      goalsAllowedAverage: null, shutouts: null, qualityStarts: null, qualityStartsPct: null });
    expect(result.landing).toBeUndefined();
  });

  it.each([
    ["missing", [{ ...log(1, 1, 1, 20, 20), games_started: null }]],
    ["conflicting", [log(1, 1, 1, 20, 20), log(1, 1, 0, 20, 20)]],
  ] as const)("withholds starts and a possible shutout with %s start credit and a present box", async (_, logs) => {
    const { roster } = await build([row(1, "20/20", 0, "60:00")], logs);
    expect(roster).toMatchObject({ gamesPlayed: 1, gamesStarted: null, shutouts: null, savePct: 1 });
  });

  it("keeps a proven shutout count when the uncredited appearance allowed a goal", async () => {
    const unknown = { ...log(1, 1, 0, 19, 20), games_started: null };
    const box = row(1, "19/20", 1, "60:00");
    expect((await build([box], [unknown])).roster).toMatchObject({ gamesPlayed: 1, gamesStarted: null, shutouts: 0 });
    const { roster } = await build([box, row(2, "10/10", 0, "60:00")], [unknown, log(1, 2, 1, 10, 10)]);
    expect(roster).toMatchObject({ gamesPlayed: 2, gamesStarted: null, shutouts: 1 });
  });

  it("preserves known relief and rules out an individual shutout in a shared game", async () => {
    const box = row(1, "8/8", 0, "20:00");
    const relief = log(1, 1, 0, 8, 8);
    expect((await build([box], [relief])).roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 0, shutouts: 0 });
    const boxes = [box, { ...row(1, "17/17", 0, "40:00"), playerId: 2 }];
    const unknown = { ...relief, games_started: null };
    expect((await build(boxes, [unknown, log(2, 1, 1, 17, 17)])).roster)
      .toMatchObject({ gamesPlayed: 1, gamesStarted: 0, shutouts: 0 });
    expect((await build(boxes, [unknown, { ...log(2, 1, 0, 17, 17), games_started: null }])).roster)
      .toMatchObject({ gamesPlayed: 1, gamesStarted: null, shutouts: 0 });
  });

  const buildDecisions = async (
    rows: ReturnType<typeof row>[],
    officialLogs: Parameters<typeof buildGoalieRows>[0]["officialLogs"],
    outcomes: string[]
  ) => {
    fixtures.goalieRows = rows;
    fixtures.outcomes = outcomes.map((outcome, i) => ({ gameId: i + 1, outcome }));
    return buildGoalieRows({
      teamId: 1, opponentTeamId: 2, games, officialLogs,
      rosterPlayers: [player, { ...player, playerId: 2, playerName: "Fixture teammate" }],
    });
  };

  it.each(["WIN", "LOSS", "TIE"])("withholds all decisions for a confirmed appearance without start credit in a %s", async outcome => {
    const unknown = { ...log(1, 1, 0, 18, 19), games_started: null };
    const result = await buildDecisions([row(1, "18/19", 1, "60:00")], [unknown], [outcome]);
    expect(result.find(r => r.playerId === 1)).toMatchObject({
      gamesPlayed: 1, gamesStarted: null, wins: null, losses: null, otl: null, shutouts: 0,
    });
  });

  it.each(["WIN", "LOSS", "TIE"])("withholds decisions when participation and start credit are both unclear in a %s", async outcome => {
    const unknown = { ...log(1, 1, 0, 0, 0), games_played: null, games_started: null, saves: null, shots_against: null };
    const result = await buildDecisions([row(1, null, 0, null)], [unknown], [outcome]);
    expect(result.find(r => r.playerId === 1)).toMatchObject({
      gamesPlayed: null, gamesStarted: null, wins: null, losses: null, otl: null, shutouts: null,
    });
  });

  it.each([true, false])("withholds a partial decision total beside a verified win (win first = %s)", async winFirst => {
    const win = log(1, 2, 1, 20, 20);
    const conflict = [log(1, 1, 1, 18, 19), log(1, 1, 0, 18, 19)];
    const boxes = [row(1, "18/19", 1, "60:00"), row(2, "20/20", 0, "60:00")];
    const result = await buildDecisions(winFirst ? boxes.reverse() : boxes,
      winFirst ? [win, ...conflict.reverse()] : [...conflict, win], ["LOSS", "WIN"]);
    expect(result.find(r => r.playerId === 1)).toMatchObject({
      gamesPlayed: 2, gamesStarted: null, wins: null, losses: null, otl: null, shutouts: 1,
    });
  });

  it.each([
    ["WIN", 1, 0, 0], ["LOSS", 0, 1, 0], ["TIE", 0, 0, 1],
  ] as const)("keeps the %s decision with a credited teammate and relief at zero", async (outcome, wins, losses, otl) => {
    const boxes = [row(1, "8/8", 0, "20:00"), { ...row(1, "16/17", 1, "40:00"), playerId: 2 }];
    const logs = [{ ...log(1, 1, 0, 8, 8), games_started: null }, log(2, 1, 1, 16, 17)];
    const result = await buildDecisions(boxes, logs, [outcome]);
    const relief = { gamesPlayed: 1, gamesStarted: 0, wins: 0, losses: 0, otl: 0, shutouts: 0 };
    expect(result.find(r => r.playerId === 1)).toMatchObject(relief);
    expect(result.find(r => r.playerId === 2)).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, wins, losses, otl });
    const missing = await buildDecisions([boxes[0]], logs, [outcome]);
    expect(missing.find(r => r.playerId === 1)).toMatchObject(relief);
    expect(missing.find(r => r.playerId === 2)).toMatchObject({ missingBoxScores: 1, gamesStarted: 1 });
    const known = await buildDecisions([boxes[0]], [log(1, 1, 0, 8, 8)], [outcome]);
    expect(known.find(r => r.playerId === 1)).toMatchObject(relief);
  });

  it.each([false, true])("withholds conflicting teammate starts in either order (reversed = %s)", async reversed => {
    const boxes = [row(1, "14/14", 0, "30:00"), { ...row(1, "13/14", 1, "30:00"), playerId: 2 }];
    const logs = [log(1, 1, 1, 14, 14), log(2, 1, 1, 13, 14)];
    const result = await buildDecisions(reversed ? boxes.reverse() : boxes, reversed ? logs.reverse() : logs, ["WIN"]);
    const unknown = {
      gamesPlayed: 1, gamesStarted: null, wins: null, losses: null, otl: null, qualityStarts: null, qualityStartsPct: null,
    };
    expect(result.find(r => r.playerId === 1)).toMatchObject({ ...unknown, shutouts: null });
    expect(result.find(r => r.playerId === 2)).toMatchObject({ ...unknown, shutouts: 0 });
  });

  it("retains conflicting start evidence from a teammate with a missing box", async () => {
    const result = await buildDecisions([row(1, "12/13", 1, "30:00")],
      [log(1, 1, 1, 12, 13), log(2, 1, 1, 8, 8)], ["LOSS"]);
    const unknown = { gamesPlayed: 1, gamesStarted: null, wins: null, losses: null, otl: null, qualityStarts: null };
    expect(result.find(r => r.playerId === 1)).toMatchObject({ ...unknown, shutouts: 0 });
    expect(result.find(r => r.playerId === 2)).toMatchObject({ ...unknown, missingBoxScores: 1 });
  });

  it("keeps one starter for repeated identical credit and ignores the opposing starter", async () => {
    const starter = log(1, 1, 1, 20, 20);
    const opponent = { ...log(2, 1, 1, 16, 17), team_abbreviation: "NYI", opponent_team_abbrev: "NJD" };
    const result = await buildDecisions([row(1, "20/20", 0, "60:00")], [starter, starter, opponent], ["WIN"]);
    expect(result.find(r => r.playerId === 1)).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, wins: 1, shutouts: 1 });
  });

  it("does not infer a start for a reliever or unknown starter", async () => {
    const relief = log(1, 1, 0, 5, 6);
    expect((await build([], [relief])).roster).toMatchObject({
      gamesPlayed: 1, gamesStarted: 0, missingBoxScores: 1,
    });
    expect((await build([], [{ ...relief, games_started: null }])).roster).toMatchObject({
      gamesPlayed: 1, gamesStarted: null, missingBoxScores: 1,
    });
  });

  it("keeps a true zero when neither source records an appearance", async () => {
    const result = await build([], []);
    expect(result.roster).toMatchObject({ gamesPlayed: 0, gamesStarted: 0, goalsAllowed: 0, shotsAgainst: 0 });
    expect(result.roster.missingBoxScores).toBeUndefined();
    expect(result.landing).toBeUndefined();
  });

  it("ignores a nonappearance, unrelated game and different player", async () => {
    const start = log(1, 1, 1, 20, 20);
    const result = await build([], [
      { ...start, games_played: 0, games_started: 0 },
      log(1, 3, 1, 20, 20), log(2, 2, 1, 20, 20),
    ]);
    expect(result.roster).toMatchObject({ gamesPlayed: 0, gamesStarted: 0, goalsAllowed: 0, shotsAgainst: 0 });
    expect(result.roster.missingBoxScores).toBeUndefined();
    expect(result.landing).toBeUndefined();
  });

  it("removes the false 100% leader when a known team's second start lacks a box and opponent", async () => {
    const result = await build([row(1, "20/20", 0, "60:00")], [
      log(1, 1, 1, 20, 20), { ...log(1, 2, 1, 15, 20), opponent_team_abbrev: null },
    ]);
    expect(result.landing).toBeUndefined();
    expect(result.roster).toMatchObject({ gamesPlayed: 2, gamesStarted: 2, missingBoxScores: 1,
      savePct: null, goalsAllowedAverage: null, shutouts: null });
  });

  it.each([
    { team_abbreviation: "NJD", opponent_team_abbrev: null },
    { team_abbreviation: null, opponent_team_abbrev: "NYI" },
    { team_abbreviation: null, opponent_team_abbrev: null },
    { team_abbreviation: "NJD", opponent_team_abbrev: "PIT" },
  ])("withholds an unsupported shutout for a missing relief box with %j", async identity => {
    const result = await build([row(1, "20/20", 0, "45:00")], [
      log(1, 1, 1, 20, 20), { ...log(2, 1, 0, 5, 6), ...identity },
    ]);
    expect(result.roster.shutouts).toBeNull();
    expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, savePct: 1 });
  });

  it.each([
    { team_abbreviation: null, opponent_team_abbrev: "NYI" },
    { team_abbreviation: null, opponent_team_abbrev: null },
    { team_abbreviation: "NJD", opponent_team_abbrev: "PIT" },
    { team_abbreviation: "PIT", opponent_team_abbrev: "NYI" },
    { team_abbreviation: "NJD", opponent_team_abbrev: "???" },
  ])("keeps only confirmed counts for unresolved identity %j, with or without a box", async identity => {
    const first = row(1, "20/20", 0, "60:00");
    for (const boxes of [[first], [first, row(2, "15/20", 5, "60:00")]]) {
      const result = await build(boxes, [log(1, 1, 1, 20, 20), { ...log(1, 2, 1, 15, 20), ...identity }]);
      expect(result.landing).toBeUndefined();
      expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, identityIncomplete: true,
        wins: null, losses: null, otl: null, goalsAllowed: null, shotsAgainst: null,
        savePct: null, goalsAllowedAverage: null, shutouts: null, qualityStarts: null, qualityStartsPct: null });
      expect(result.roster.missingBoxScores).toBeUndefined();
    }
  });

  it("does not assign a pre-trade box from current membership when its log is missing", async () => {
    const result = await build([row(1, "20/20", 0, "60:00"), row(2, "10/20", 10, "60:00")],
      [log(1, 1, 1, 20, 20)]);
    expect(result.roster).toMatchObject({ identityIncomplete: true, gamesPlayed: 1, gamesStarted: 1,
      savePct: null, goalsAllowedAverage: null, shutouts: null });
    expect(result.landing).toBeUndefined();
  });

  it("distinguishes a completely unattributed appearance from a confirmed zero", async () => {
    const result = await build([], [{ ...log(1, 1, 1, 20, 20), team_abbreviation: null }]);
    expect(result.roster).toMatchObject({ identityIncomplete: true, gamesPlayed: null,
      gamesStarted: null, savePct: null, shutouts: null });
    expect(result.landing).toBeUndefined();
  });

  it("uses a known game-time side for a blank opponent even across a trade", async () => {
    const result = await build([row(1, "20/20", 0, "60:00"), row(2, "10/20", 10, "60:00")], [
      { ...log(1, 1, 1, 20, 20), opponent_team_abbrev: " " },
      { ...log(1, 2, 1, 10, 20), team_abbreviation: "NYI", opponent_team_abbrev: null },
    ]);
    expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, savePct: 1, shutouts: 1 });
    expect(result.landing).toMatchObject({ gamesPlayed: 1, savePct: 1 });
  });

  it("does not block a shutout for a confirmed opposing goalie or a nonparticipant", async () => {
    const result = await build([row(1, "20/20", 0, "60:00")], [
      log(1, 1, 1, 20, 20),
      { ...log(2, 1, 1, 15, 20), team_abbreviation: "NYI", opponent_team_abbrev: null },
      { ...log(3, 1, 0, 0, 0), team_abbreviation: null, games_played: 0 },
    ]);
    expect(result.roster.shutouts).toBe(1);
  });

  it("counts an agreed appearance once if duplicate records disagree about the start", async () => {
    const start = log(1, 1, 1, 20, 20);
    const relief = { ...start, games_started: 0 };
    for (const logs of [[start, relief], [relief, start]]) {
      const result = await build([], logs);
      expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: null,
        missingBoxScores: 1, savePct: null, shutouts: null });
      expect(result.landing).toBeUndefined();
    }
  });

  it("does not let conflicting logs choose a side by row order", async () => {
    const a = log(1, 2, 1, 15, 20);
    const b = { ...a, team_abbreviation: "NYI", opponent_team_abbrev: "NJD" };
    for (const logs of [[a, b], [b, a]]) {
      const result = await build([row(1, "20/20", 0, "60:00")], [log(1, 1, 1, 20, 20), ...logs]);
      expect(result.roster).toMatchObject({ gamesPlayed: 1, identityIncomplete: true, savePct: null });
      expect(result.landing).toBeUndefined();
    }
  });

  it("retains verified missing boxes separately from unresolved games and unknown starts", async () => {
    const result = await build([], [
      { ...log(1, 1, 1, 20, 20), games_started: null, opponent_team_abbrev: null },
      { ...log(1, 2, 1, 10, 20), team_abbreviation: null },
    ]);
    expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: null, missingBoxScores: 1,
      identityIncomplete: true, savePct: null, shutouts: null });
    expect(result.landing).toBeUndefined();
  });

  it("excludes pre-trade games for the other side, with or without a box", async () => {
    const logs = [
      { ...log(1, 1, 1, 18, 20), team_abbreviation: " njd ", opponent_team_abbrev: "nyi" },
      { ...log(1, 2, 1, 10, 20), team_abbreviation: "NYI", opponent_team_abbrev: "NJD" },
    ];
    const own = row(1, "18/20", 2, "60:00");
    for (const boxes of [[own], [own, row(2, "10/20", 10, "60:00")]]) {
      const result = await build(boxes, logs);
      expect(result.roster).toMatchObject({ gamesPlayed: 1, gamesStarted: 1, goalsAllowed: 2, savePct: 0.9 });
      expect(result.roster.missingBoxScores).toBeUndefined();
      expect(result.landing).toMatchObject({ gamesPlayed: 1, savePct: 0.9 });
    }
  });

  it.each([true, false])("withholds a shutout for a missing relief box (still on roster = %s)", async onRoster => {
    fixtures.goalieRows = [row(1, "20/20", 0, "45:00")];
    const result = await buildGoalieRows({ teamId: 1, opponentTeamId: 2, games,
      rosterPlayers: onRoster ? [player, { ...player, playerId: 2 }] : [player],
      officialLogs: [log(1, 1, 1, 20, 20), log(2, 1, 0, 5, 6)] });
    expect(result.find(r => r.playerId === 1)?.shutouts).toBeNull();
  });

  it("does not manufacture a shutout by excluding a possible relief appearance", async () => {
    fixtures.goalieRows = [row(1, "20/20", 0, "60:00"), { ...row(1, null, 0, null), playerId: 2 }];
    const result = await buildGoalieRows({ teamId: 1, opponentTeamId: 2, games,
      rosterPlayers: [player, { ...player, playerId: 2 }], officialLogs: [log(1, 1, 1, 20, 20)] });
    expect(result.find(r => r.playerId === 1)?.shutouts).toBeNull();
  });
});
