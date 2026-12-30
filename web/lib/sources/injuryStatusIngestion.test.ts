import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildTeamStatusDirectory,
  detectReturningStatusRows,
  fetchCurrentHomepagePlayerStatuses,
  fetchCurrentPlayerStatusRows,
  mapPlayerStatusRowsToHomepageRows,
  normalizeBellMediaInjuryRows,
  normalizeGameDayTweetsNewsStatusRows,
  parseGameDayTweetsNewsPage,
  selectCurrentPlayerStatusRows,
  inferInjuryAttributes,
  toGameDayTweetsNewsProvenanceRows,
  toInjurySourceProvenanceRows
} from "./injuryStatusIngestion";

describe("injuryStatusIngestion", () => {
  it("normalizes Bell Media injuries into canonical player/team rows", () => {
    const rows = normalizeBellMediaInjuryRows({
      rawTeams: [
        {
          competitor: { shortName: "Tampa Bay" },
          playerInjuries: [
            {
              date: "2026-04-21",
              status: "Out",
              description: "Upper body",
              player: { displayName: "Andrei Vasilevskiy" }
            }
          ]
        }
      ],
      snapshotDate: "2026-04-21",
      observedAt: "2026-04-21T12:00:00.000Z",
      directory: buildTeamStatusDirectory(),
      rosterByTeam: new Map([
        [
          14,
          [
            {
              playerId: 7,
              fullName: "Andrei Vasilevskiy",
              lastName: "Vasilevskiy",
              teamId: 14
            }
          ]
        ]
      ])
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      player_id: 7,
      team_id: 14,
      team_abbreviation: "TBL",
      status_state: "injured",
      raw_status: "Out",
      status_detail: "Upper body",
      metadata: {
        injuryAttributes: {
          bodyRegion: "upper_body",
          confidence: "medium"
        }
      }
    });
  });

  it("infers severity, body region, return windows, and return limitations from injury text", () => {
    expect(
      inferInjuryAttributes({
        rawStatus: "Out",
        statusDetail: "Lower-body surgery; week-to-week",
        classification: "injury"
      })
    ).toMatchObject({
      severityTier: "severe",
      bodyRegion: "lower_body",
      expectedReturnWindow: "multi_week",
      confidence: "high"
    });

    expect(
      inferInjuryAttributes({
        text: "Eriksson Ek will not travel and remains day-to-day with an upper-body issue.",
        classification: "questionable"
      })
    ).toMatchObject({
      severityTier: "minor",
      bodyRegion: "upper_body",
      expectedReturnWindow: "day_to_day",
      returnLimitations: ["will_not_travel"],
      confidence: "high"
    });
  });

  it("does not infer a return from disappearance from the injury feed", () => {
    const rows = detectReturningStatusRows({
      snapshotDate: "2026-04-22",
      observedAt: "2026-04-22T12:00:00.000Z",
      latestStatuses: [
        {
          player_id: 7,
          player_name: "Andrei Vasilevskiy",
          team_id: 14,
          team_abbreviation: "TBL",
          status_state: "injured",
          raw_status: "Out"
        }
      ],
      currentInjuredRows: []
    });

    expect(rows).toEqual([]);
  });

  it("parses GameDayTweets news into injury and return status candidates", () => {
    const items = parseGameDayTweetsNewsPage({
      html: `
        <body>
          <blockquote class="tweet">
            <a class="handle" href="https://twitter.com/HabsPR">@HabsPR</a>
            Samuel Montembeault will play tonight.
            <a href="https://twitter.com/GameDayNewsNHL/status/1">Apr 22, 2026</a>
          </blockquote>
          <blockquote class="tweet">
            <a class="handle" href="https://twitter.com/HabsPR">@HabsPR</a>
            Brendan Gallagher confirmed out with a lower-body injury.
            <a href="https://twitter.com/GameDayNewsNHL/status/2">Apr 22, 2026</a>
          </blockquote>
        </body>
      `,
      sourceUrl: "https://www.gamedaytweets.com/news",
      rosterEntries: [
        {
          playerId: 20,
          fullName: "Samuel Montembeault",
          lastName: "Montembeault",
          teamId: 8
        },
        {
          playerId: 21,
          fullName: "Brendan Gallagher",
          lastName: "Gallagher",
          teamId: 8
        }
      ],
      directory: buildTeamStatusDirectory()
    });

    const rows = normalizeGameDayTweetsNewsStatusRows({
      items,
      snapshotDate: "2026-04-22",
      observedAt: "2026-04-22T12:00:00.000Z"
    });

    expect(items).toHaveLength(2);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          player_id: 20,
          status_state: "returning",
          source_name: "gamedaytweets-news"
        }),
        expect.objectContaining({
          player_id: 21,
          status_state: "injured",
          source_name: "gamedaytweets-news"
        })
      ])
    );
  });

  it("keeps questionable injury news and ignores transaction-only or lineup-only tweets", () => {
    const items = parseGameDayTweetsNewsPage({
      html: `
        <body>
          <blockquote class="tweet">
            <a class="handle" href="https://twitter.com/WildPR">@WildPR</a>
            Joel Eriksson Ek is a game-time decision after limited practice.
            <a href="https://twitter.com/GameDayNewsNHL/status/3">Apr 22, 2026</a>
          </blockquote>
          <blockquote class="tweet">
            <a class="handle" href="https://twitter.com/WildPR">@WildPR</a>
            Joel Eriksson Ek recalled from Iowa.
            <a href="https://twitter.com/GameDayNewsNHL/status/4">Apr 22, 2026</a>
          </blockquote>
          <blockquote class="tweet">
            <a class="handle" href="https://twitter.com/WildPR">@WildPR</a>
            Joel Eriksson Ek centered the second line at morning skate.
            <a href="https://twitter.com/GameDayNewsNHL/status/5">Apr 22, 2026</a>
          </blockquote>
        </body>
      `,
      sourceUrl: "https://www.gamedaytweets.com/news",
      rosterEntries: [
        {
          playerId: 97,
          fullName: "Joel Eriksson Ek",
          lastName: "Eriksson Ek",
          teamId: 30
        }
      ],
      directory: buildTeamStatusDirectory()
    });

    const rows = normalizeGameDayTweetsNewsStatusRows({
      items,
      snapshotDate: "2026-04-22",
      observedAt: "2026-04-22T12:00:00.000Z"
    });

    expect(items.map((item) => item.classification)).toEqual([
      "questionable",
      "transaction",
      "other"
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      player_id: 97,
      status_state: "injured",
      raw_status: "Questionable",
      metadata: {
        injuryAttributes: {
          severityTier: "minor",
          expectedReturnWindow: "day_to_day",
          returnLimitations: ["game_time_decision", "limited_practice"]
        }
      }
    });
  });

  it("maps returning rows into homepage-friendly display copy", () => {
    expect(
      mapPlayerStatusRowsToHomepageRows([
        {
          snapshot_date: "2026-04-22",
          player_id: 7,
          player_name: "Andrei Vasilevskiy",
          team_abbreviation: "TBL",
          status_state: "returning",
          raw_status: "Out",
          status_detail: null
        }
      ])
    ).toEqual([
      {
        date: "2026-04-22",
        team: "TBL",
        player: {
          id: 7,
          displayName: "Andrei Vasilevskiy"
        },
        status: "Returning",
        description: "No longer listed on the injury report.",
        statusState: "returning"
      }
    ]);
  });

  it("writes injury provenance rows with a non-game sentinel id", () => {
    const rows = toInjurySourceProvenanceRows(
      [
        {
          capture_key: "2026-04-22:14:7:injured:bell-tsn",
          snapshot_date: "2026-04-22",
          observed_at: "2026-04-22T12:00:00.000Z",
          player_id: 7,
          player_name: "Andrei Vasilevskiy",
          team_id: 14,
          team_abbreviation: "TBL",
          status_state: "injured",
          raw_status: "Out",
          status_detail: "Upper body",
          source_name: "bell-tsn",
          source_url:
            "https://stats.sports.bellmedia.ca/sports/hockey/leagues/nhl/playerInjuries?brand=tsn&type=json",
          source_rank: 1,
          status_expires_at: null,
          metadata: {},
          updated_at: "2026-04-22T12:00:00.000Z"
        }
      ],
      new Map([[14, 2025020001]])
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity_id: 7,
      source_type: "injury",
      game_id: 2025020001
    });
  });

  it("writes GameDayTweets news provenance rows for matched players", () => {
    const rows = toGameDayTweetsNewsProvenanceRows(
      [
        {
          classification: "transaction",
          playerId: 20,
          playerName: "Samuel Montembeault",
          teamId: 8,
          teamAbbreviation: "MTL",
          sourceHandle: "https://twitter.com/HabsPR",
          sourceUrl: "https://www.gamedaytweets.com/news",
          tweetUrl: "https://twitter.com/GameDayNewsNHL/status/1",
          postedLabel: "Apr 22, 2026",
          text: "Samuel Montembeault was recalled from Laval."
        }
      ],
      "2026-04-22",
      "2026-04-22T12:00:00.000Z",
      new Map([[8, 2025020002]])
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      entity_id: 20,
      source_type: "news",
      source_name: "gamedaytweets-news",
      game_id: 2025020002
    });
  });

  it("prefers the freshest non-expired injury status at the best source rank", () => {
    const rows = selectCurrentPlayerStatusRows({
      now: "2026-04-21T18:00:00.000Z",
      rows: [
        {
          snapshot_date: "2026-04-21",
          observed_at: "2026-04-21T16:00:00.000Z",
          player_id: 7,
          player_name: "Andrei Vasilevskiy",
          team_id: 14,
          team_abbreviation: "TBL",
          status_state: "returning",
          raw_status: "Returning",
          status_detail: "No longer listed on the injury report.",
          source_name: "backup-source",
          source_url: null,
          source_rank: 2,
          status_expires_at: "2026-04-28T16:00:00.000Z",
          updated_at: "2026-04-21T16:00:00.000Z"
        },
        {
          snapshot_date: "2026-04-21",
          observed_at: "2026-04-21T15:00:00.000Z",
          player_id: 7,
          player_name: "Andrei Vasilevskiy",
          team_id: 14,
          team_abbreviation: "TBL",
          status_state: "injured",
          raw_status: "Out",
          status_detail: "Upper body",
          source_name: "bell-tsn",
          source_url: null,
          source_rank: 1,
          status_expires_at: null,
          updated_at: "2026-04-21T15:00:00.000Z"
        },
        {
          snapshot_date: "2026-04-20",
          observed_at: "2026-04-20T15:00:00.000Z",
          player_id: 9,
          player_name: "Expired Player",
          team_id: 14,
          team_abbreviation: "TBL",
          status_state: "returning",
          raw_status: "Returning",
          status_detail: "Expired row",
          source_name: "bell-tsn",
          source_url: null,
          source_rank: 1,
          status_expires_at: "2026-04-21T12:00:00.000Z",
          updated_at: "2026-04-20T15:00:00.000Z"
        }
      ]
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      player_id: 7,
      status_state: "injured",
      source_rank: 1
    });
  });
});


describe("Home injury history", () => {
  const [out] = normalizeBellMediaInjuryRows({
    rawTeams: [{
      competitor: { shortName: "Tampa Bay" },
      playerInjuries: [{ status: "Out", player: { displayName: "Sam Vale" } }]
    }],
    snapshotDate: "2035-12-10",
    observedAt: "2035-12-10T12:00:00Z",
    directory: buildTeamStatusDirectory(),
    rosterByTeam: new Map([[14, [{ playerId: 7, fullName: "Sam Vale", lastName: "Vale", teamId: 14 }]]])
  });
  const [back] = normalizeGameDayTweetsNewsStatusRows({
    items: [{
      classification: "returning", playerId: 7, playerName: " SAM VALE ", teamId: 14,
      teamAbbreviation: "TBL", sourceHandle: null, sourceUrl: "https://example.invalid",
      tweetUrl: null, postedLabel: null, text: "Sam Vale will play."
    }],
    snapshotDate: "2035-12-12",
    observedAt: "2035-12-12T12:00:00Z"
  });
  const oldInjury = mapPlayerStatusRowsToHomepageRows([out]);

  function source(rows: object[], players: object[] = [{ id: 7, position: "C" }]) {
    const lookup = vi.fn().mockResolvedValue({ data: players, error: null });
    const history = {
      select: () => history, order: () => history, limit: () => ({ data: rows, error: null })
    };
    const supabase = {
      from: (table: string) => table === "player_status_history" ? history : {
        select: (fields: string) => ({ in: (key: string, ids: number[]) => lookup(table, fields, key, ids) })
      }
    };
    return { supabase, lookup };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2035-12-16T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("shows the three-day return, then closes only its older injury at expiry", async () => {
    const db = source([out, back]);
    vi.setSystemTime(new Date("2035-12-14T12:00:00Z"));
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(mapPlayerStatusRowsToHomepageRows([back]));
    expect(db.lookup).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2035-12-15T12:00:00Z"));
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual([]);
    expect(db.lookup).toHaveBeenCalledWith("players", "id,position", "id", [7]);
    expect(await fetchCurrentPlayerStatusRows(db)).toMatchObject([{ player_id: 7, status_state: "injured" }]);
    expect(db.lookup).toHaveBeenCalledTimes(1);
  });

  it("leaves other players, clubs, names and later injuries visible after expiry", async () => {
    const others = [
      { ...out, player_id: 8 },
      { ...out, team_id: 9, team_abbreviation: "OTT" },
      { ...out, player_name: "Sam Vail" },
      { ...out, snapshot_date: "2035-12-15", observed_at: "2035-12-15T13:00:00Z" }
    ];
    const current = (rows: typeof others) => mapPlayerStatusRowsToHomepageRows(selectCurrentPlayerStatusRows({ rows }));
    const db = source([out, back, ...others]);
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(current(others));
    expect(db.lookup).not.toHaveBeenCalled();
    expect(await fetchCurrentHomepagePlayerStatuses(source([back, ...others.slice(0, 3), out])))
      .toEqual(current(others.slice(0, 3)));
  });

  it.each([
    {
      scenario: "a later injury written to an earlier snapshot",
      injuryDay: "2044-06-04", injuryTime: "2044-06-09T13:00:00Z",
      returnDay: "2044-06-06", returnTime: "2044-06-06T12:00:00Z", expiry: "2044-06-09T12:00:00Z"
    },
    {
      scenario: "a return written to a future snapshot before the injury",
      injuryDay: "2044-06-06", injuryTime: "2044-06-06T13:00:00Z",
      returnDay: "2044-06-07", returnTime: "2044-06-05T12:00:00Z", expiry: "2044-06-08T12:00:00Z"
    }
  ])("keeps the newer Out for $scenario", async ({ injuryDay, injuryTime, returnDay, returnTime, expiry }) => {
    vi.setSystemTime(new Date("2044-06-10T12:00:00Z"));
    const injury = {
      ...out, snapshot_date: injuryDay, observed_at: injuryTime, updated_at: injuryTime, status_detail: "Second injury"
    };
    const returned = {
      ...back, snapshot_date: returnDay, observed_at: returnTime, updated_at: returnTime, status_expires_at: expiry
    };
    for (const rows of [[returned, injury], [injury, returned]]) {
      const db = source(rows);
      expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(mapPlayerStatusRowsToHomepageRows([injury]));
      expect(db.lookup).not.toHaveBeenCalled();
    }
  });

  it.each([
    { scenario: "a dated Bell run", snapshot: "2044-06-02", report: out },
    { scenario: "lower-priority news on the same snapshot day", snapshot: "2044-06-04", report: back }
  ])("keeps the shown injury when $scenario hides a newer injury", async ({ snapshot, report }) => {
    vi.setSystemTime(new Date("2044-06-10T12:00:00Z"));
    const shown = { ...out, snapshot_date: "2044-06-04", observed_at: "2044-06-04T12:00:00Z" };
    const returned = {
      ...back, snapshot_date: "2044-06-06", observed_at: "2044-06-06T12:00:00Z",
      status_expires_at: "2044-06-09T12:00:00Z"
    };
    const hidden = {
      ...report, snapshot_date: snapshot, observed_at: "2044-06-09T13:00:00Z",
      status_state: "injured", raw_status: "Out", status_detail: "Second injury", status_expires_at: null
    };
    const db = source([returned, shown, hidden]);
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(mapPlayerStatusRowsToHomepageRows([shown]));
    expect(db.lookup).not.toHaveBeenCalled();
  });

  it("still closes the older injury when a later Questionable has itself expired", async () => {
    const expired = {
      ...back, status_state: "injured", raw_status: "Questionable", snapshot_date: out.snapshot_date,
      observed_at: "2035-12-14T12:00:00Z", status_expires_at: "2035-12-16T12:00:00Z"
    };
    expect(await fetchCurrentHomepagePlayerStatuses(source([out, back, expired]))).toEqual([]);
  });

  it.each([back.observed_at, "2035-12-12T07:00:00-05:00", null, "", "invalid"])(
    "preserves the older snapshot when the injury observation is tied or unknown (%s)",
    async observed_at => {
      const db = source([{ ...out, observed_at }, back]);
      expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(oldInjury);
      expect(db.lookup).not.toHaveBeenCalled();
    }
  );

  it("requires both snapshot order and observed order across dates", async () => {
    const justBefore = { ...out, observed_at: "2035-12-12T11:59:59.999Z" };
    expect(await fetchCurrentHomepagePlayerStatuses(source([back, justBefore]))).toEqual([]);
    const newerDay = { ...justBefore, snapshot_date: "2035-12-13" };
    expect(await fetchCurrentHomepagePlayerStatuses(source([back, newerDay])))
      .toEqual(mapPlayerStatusRowsToHomepageRows([newerDay]));
  });

  it("keeps same-day source priority and requires a strictly later return for equal ranks", async () => {
    const sameDay = { ...out, snapshot_date: back.snapshot_date, observed_at: "2035-12-12T10:00:00Z" };
    const read = (row: typeof out) => fetchCurrentHomepagePlayerStatuses(source([back, row]));
    expect(await read(sameDay)).toEqual(mapPlayerStatusRowsToHomepageRows([sameDay]));
    const sameRank = { ...sameDay, source_rank: back.source_rank };
    for (const observed_at of [back.observed_at, "2035-12-12T14:00:00Z", ""]) {
      const injury = { ...sameRank, observed_at };
      expect(await read(injury)).toEqual(mapPlayerStatusRowsToHomepageRows([injury]));
    }
    expect(await read(sameRank)).toEqual([]);
  });

  it("cannot close an injury with a missing or invalid date, player, name or club", async () => {
    for (const change of [
      { player_id: null }, { player_id: 0 }, { team_id: null }, { team_id: 0 }, { player_name: " " },
      { snapshot_date: null }, { snapshot_date: "2036-02-31" }, { snapshot_date: "invalid" },
      { observed_at: null }, { observed_at: "invalid" }, { status_expires_at: "2035-12-11T12:00:00Z" },
      { team_abbreviation: "OTT" }
    ]) {
      expect(await fetchCurrentHomepagePlayerStatuses(source([out, { ...back, ...change }]))).toEqual(oldInjury);
    }
    for (const change of [{ player_id: null }, { team_id: null }, { player_name: "" }]) {
      const injury = { ...out, ...change };
      expect(await fetchCurrentHomepagePlayerStatuses(source([injury, { ...back, ...change }])))
        .toEqual(mapPlayerStatusRowsToHomepageRows([injury]));
    }
  });

  it("closes only confirmed skaters and keeps goalie, unknown and failed lookups unchanged", async () => {
    for (const position of ["C", "L", "R", "LW", "RW", "D"]) {
      expect(await fetchCurrentHomepagePlayerStatuses(source([back, out], [{ id: 7, position }]))).toEqual([]);
    }
    for (const players of [[], [{ id: 7, position: "G" }], [{ id: 7, position: null }],
      [{ id: 7, position: "F" }], [{ id: 8, position: "C" }],
      [{ id: 7, position: "G" }, { id: 7, position: "D" }]]) {
      expect(await fetchCurrentHomepagePlayerStatuses(source([out, back], players))).toEqual(oldInjury);
    }
    const db = source([out, back]);
    db.lookup.mockResolvedValueOnce({ data: [{ id: 7, position: "C" }], error: new Error("partial") })
      .mockRejectedValueOnce(new Error("unavailable"));
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(oldInjury);
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(oldInjury);
  });

  it("leaves a goalie and an unknown position in the same batch as a skater", async () => {
    const goalie = { ...out, player_id: 8, player_name: "River Moss" };
    const unknown = { ...out, player_id: 9, player_name: "Kit Lake" };
    const db = source([
      out, back, goalie, { ...back, player_id: 8, player_name: goalie.player_name },
      unknown, { ...back, player_id: 9, player_name: unknown.player_name }
    ], [{ id: 8, position: "G" }, { id: 7, position: "D" }]);
    expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(mapPlayerStatusRowsToHomepageRows([unknown, goalie]));
    expect(db.lookup).toHaveBeenCalledTimes(1);
    expect(db.lookup).toHaveBeenCalledWith("players", "id,position", "id", [7, 8, 9]);
  });

  it("keeps omissions and expired Questionable separate from a confirmed return", async () => {
    const questionable = { ...back, status_state: "injured", raw_status: "Questionable" };
    for (const rows of [[out], [out, questionable]]) {
      const db = source(rows);
      expect(await fetchCurrentHomepagePlayerStatuses(db)).toEqual(oldInjury);
      expect(db.lookup).not.toHaveBeenCalled();
    }
    expect(await fetchCurrentHomepagePlayerStatuses(source([]))).toBeNull();
    expect(await fetchCurrentHomepagePlayerStatuses(source([questionable]))).toBeNull();
  });
});

describe("tweet injury event regressions", () => {
  it("never interprets a negated return as same-day availability", () => {
    for (const text of ["not available tonight", "will not return to the lineup tonight"]) {
      const result = inferInjuryAttributes({ text });
      expect(result.expectedReturnWindow).not.toBe("same_day");
      expect(result.returnLimitations).not.toContain("returning_to_lineup");
    }
  });
});
