import { afterEach, describe, expect, it, vi } from "vitest";

import {
  americanOddsToImpliedProbability,
  buildHistoricalMarketOddsImportRejectedProvenanceRows,
  buildMarketOddsSourceProvenanceRows,
  buildRejectedMarketOddsSourceProvenanceRows,
  calculateNoVigMoneylineProbabilities,
  ESPN_MARKET_ODDS_SOURCE_NAME,
  EspnOddsHttpError,
  ESPN_MARKET_ODDS_REJECTED_SOURCE_NAME,
  HISTORICAL_MARKET_ODDS_IMPORT_REJECTED_SOURCE_NAME,
  HISTORICAL_MARKET_ODDS_IMPORT_SOURCE_NAME,
  fetchEspnNhlOdds,
  importHistoricalMarketOddsSnapshots,
  ingestEspnNhlOddsSnapshots,
  marketOddsSnapshotRowToEspnGameOdds,
  mergeEspnOddsPreferPersisted,
  parseAmericanOdds,
  parseRequestedOddsDateBatches,
  parseRequestedOddsDates,
} from "./espnOdds";

describe("ESPN NHL odds", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses requested date ranges and caps the request window", () => {
    expect(
      parseRequestedOddsDates({
        fromDate: "2026-06-14",
        toDate: "2026-06-16",
      }),
    ).toEqual(["2026-06-14", "2026-06-15", "2026-06-16"]);

    expect(
      parseRequestedOddsDates({
        dates: "20260614,2026-06-14,invalid,20260615",
      }),
    ).toEqual(["2026-06-14", "2026-06-15"]);

    expect(
      parseRequestedOddsDates({
        fromDate: "2026-06-14",
      }),
    ).toEqual([
      "2026-06-14",
      "2026-06-15",
      "2026-06-16",
      "2026-06-17",
      "2026-06-18",
      "2026-06-19",
      "2026-06-20",
      "2026-06-21",
    ]);
  });

  it("chunks requested date windows into ESPN-safe batches", () => {
    expect(
      parseRequestedOddsDateBatches({
        fromDate: "2026-06-01",
        toDate: "2026-06-20",
      }).map((batch) => batch.length),
    ).toEqual([14, 6]);

    expect(
      parseRequestedOddsDateBatches({
        dates: "20260601,20260602,20260603,20260604",
        batchSize: 2,
        maxDates: 3,
      }),
    ).toEqual([
      ["2026-06-01", "2026-06-02"],
      ["2026-06-03"],
    ]);
  });

  it("supports relative date offsets for cron-safe odds windows", () => {
    const now = new Date("2026-06-15T23:30:00.000Z");

    expect(
      parseRequestedOddsDates({
        fromOffsetDays: -1,
        toOffsetDays: 1,
        now,
      }),
    ).toEqual(["2026-06-14", "2026-06-15", "2026-06-16"]);

    expect(
      parseRequestedOddsDateBatches({
        fromOffsetDays: 0,
        maxDates: 2,
        now,
      }),
    ).toEqual([["2026-06-15"]]);
  });

  it("converts American moneylines to no-vig probabilities", () => {
    expect(parseAmericanOdds("+120")).toBe(120);
    expect(parseAmericanOdds("-140")).toBe(-140);
    expect(americanOddsToImpliedProbability("-120")).toBeCloseTo(0.545455);

    expect(
      calculateNoVigMoneylineProbabilities({
        homeMoneyline: "-120",
        awayMoneyline: "+100",
      }),
    ).toMatchObject({
      home: 0.521739,
      away: 0.478261,
      overround: 0.045455,
    });
  });

  it("retains a denied provider request without retrying or treating it as empty odds", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 403 });
    vi.stubGlobal("fetch", fetchMock);
    const client = { from: vi.fn() };

    await expect(ingestEspnNhlOddsSnapshots({
      client: client as any,
      dates: ["2026-10-04"],
      now: new Date("2026-10-04T11:34:01.335Z"),
    })).rejects.toMatchObject({
      name: "EspnOddsHttpError",
      message: "ESPN odds request failed with 403",
      requestedDate: "2026-10-04",
      httpStatus: 403,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(client.from).not.toHaveBeenCalled();
  });

  it("carries the exact scoreboard source URL on HTTP failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403 }));

    const error = await fetchEspnNhlOdds(["2026-10-04"]).catch((error) => error);
    expect(error).toBeInstanceOf(EspnOddsHttpError);
    expect(error.sourceUrl).toBe(
      "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?dates=20261004",
    );
  });

  it("normalizes ESPN odds to the page payload shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [
            {
              id: "401874176",
              name: "Carolina Hurricanes at Vegas Golden Knights",
              date: "2026-06-15T00:00Z",
              status: { type: { description: "Scheduled" } },
              competitions: [
                {
                  competitors: [
                    {
                      homeAway: "home",
                      team: { abbreviation: "VGK" },
                    },
                    {
                      homeAway: "away",
                      team: { abbreviation: "CAR" },
                    },
                  ],
                  odds: [
                    {
                      provider: { displayName: "DraftKings" },
                      moneyline: {
                        home: { close: { odds: "-105" } },
                        away: { close: { odds: "-115" } },
                      },
                      pointSpread: {
                        home: { close: { line: "+1.5", odds: "-265" } },
                        away: { close: { line: "-1.5", odds: "+215" } },
                      },
                      total: {
                        over: { close: { line: "o5.5", odds: "-130" } },
                        under: { close: { line: "u5.5", odds: "+110" } },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      })),
    );

    const odds = await fetchEspnNhlOdds(["2026-06-14"]);

    expect(odds).toEqual([
      {
        gameId: "401874176",
        requestedDate: "2026-06-14",
        localDate: "2026-06-14",
        name: "Carolina Hurricanes at Vegas Golden Knights",
        date: "2026-06-15T00:00Z",
        status: "Scheduled",
        homeTeam: "VGK",
        awayTeam: "CAR",
        provider: "DraftKings",
        moneyline: { home: "-105", away: "-115" },
        spread: {
          home: { line: "+1.5", odds: "-265" },
          away: { line: "-1.5", odds: "+215" },
        },
        total: {
          over: { line: "o5.5", odds: "-130" },
          under: { line: "u5.5", odds: "+110" },
        },
      },
    ]);
  });

  it("stores canonical source provenance on live ESPN market odds snapshots", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [
            {
              id: "401874176",
              name: "Carolina Hurricanes at Vegas Golden Knights",
              date: "2026-06-15T00:00:00.000Z",
              status: { type: { description: "Scheduled" } },
              competitions: [
                {
                  competitors: [
                    {
                      homeAway: "home",
                      team: { abbreviation: "VGK" },
                    },
                    {
                      homeAway: "away",
                      team: { abbreviation: "CAR" },
                    },
                  ],
                  odds: [
                    {
                      provider: { displayName: "DraftKings" },
                      moneyline: {
                        home: { close: { odds: "-105" } },
                        away: { close: { odds: "-115" } },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      })),
    );
    const insertedSnapshots: any[] = [];
    const fromMock = vi.fn((table: string) => {
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 54, abbreviation: "VGK" },
                { id: 12, abbreviation: "CAR" },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 2025020001,
                  date: "2026-06-14",
                  startTime: "2026-06-15T00:00:00.000Z",
                  homeTeamId: 54,
                  awayTeamId: 12,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "game_prediction_market_odds_snapshots") {
        return {
          insert: vi.fn((rows: any[]) => {
            insertedSnapshots.push(...rows);
            return Promise.resolve({ error: null });
          }),
        };
      }
      return {
        upsert: vi.fn().mockResolvedValue({ error: null }),
      };
    });

    const result = await ingestEspnNhlOddsSnapshots({
      client: { from: fromMock } as any,
      dates: ["2026-06-14"],
      capturedAt: "2026-06-14T23:50:00.000Z",
      now: new Date("2026-06-14T23:50:30.000Z"),
      dryRun: false,
    });

    expect(result.insertedSnapshots).toBe(1);
    expect(insertedSnapshots[0]).toMatchObject({
      provenance: {
        source_name: ESPN_MARKET_ODDS_SOURCE_NAME,
        provider: "espn_site_api",
        capture_recorded_at: "2026-06-14T23:50:30.000Z",
      },
      metadata: {
        source_name: ESPN_MARKET_ODDS_SOURCE_NAME,
        capture_recorded_at: "2026-06-14T23:50:30.000Z",
      },
    });
  });

  it("normalizes time-only live ESPN event starts before inserting odds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [
            {
              id: "401874176",
              name: "Carolina Hurricanes at Vegas Golden Knights",
              date: "19:00:00",
              status: { type: { description: "Scheduled" } },
              competitions: [
                {
                  competitors: [
                    {
                      homeAway: "home",
                      team: { abbreviation: "VGK" },
                    },
                    {
                      homeAway: "away",
                      team: { abbreviation: "CAR" },
                    },
                  ],
                  odds: [
                    {
                      provider: { displayName: "DraftKings" },
                      moneyline: {
                        home: { close: { odds: "-105" } },
                        away: { close: { odds: "-115" } },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      })),
    );
    const insertedSnapshots: any[] = [];
    const fromMock = vi.fn((table: string) => {
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 54, abbreviation: "VGK" },
                { id: 12, abbreviation: "CAR" },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 2025020001,
                  date: "2026-06-15",
                  startTime: "19:00:00",
                  homeTeamId: 54,
                  awayTeamId: 12,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "game_prediction_market_odds_snapshots") {
        return {
          insert: vi.fn((rows: any[]) => {
            insertedSnapshots.push(...rows);
            return Promise.resolve({ error: null });
          }),
        };
      }
      return {
        upsert: vi.fn().mockResolvedValue({ error: null }),
      };
    });

    const result = await ingestEspnNhlOddsSnapshots({
      client: { from: fromMock } as any,
      dates: ["2026-06-15"],
      capturedAt: "2026-06-15T15:00:00.000Z",
      now: new Date("2026-06-15T15:00:30.000Z"),
      dryRun: false,
    });

    expect(result.insertedSnapshots).toBe(1);
    expect(insertedSnapshots[0]).toMatchObject({
      event_start_at: "2026-06-15T19:00:00.000Z",
    });
  });

  it("refuses to store odds captured after puck drop", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          events: [
            {
              id: "401874176",
              name: "Carolina Hurricanes at Vegas Golden Knights",
              date: "2026-06-15T00:00:00.000Z",
              status: { type: { description: "Scheduled" } },
              competitions: [
                {
                  competitors: [
                    {
                      homeAway: "home",
                      team: { abbreviation: "VGK" },
                    },
                    {
                      homeAway: "away",
                      team: { abbreviation: "CAR" },
                    },
                  ],
                  odds: [
                    {
                      provider: { displayName: "DraftKings" },
                      moneyline: {
                        home: { close: { odds: "-105" } },
                        away: { close: { odds: "-115" } },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      })),
    );
    const fromMock = vi.fn((table: string) => {
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 54, abbreviation: "VGK" },
                { id: 12, abbreviation: "CAR" },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 2025020001,
                  date: "2026-06-14",
                  startTime: "2026-06-15T00:00:00.000Z",
                  homeTeamId: 54,
                  awayTeamId: 12,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      return {
        insert: vi.fn().mockResolvedValue({ error: null }),
      };
    });

    const result = await ingestEspnNhlOddsSnapshots({
      client: { from: fromMock } as any,
      dates: ["2026-06-14"],
      capturedAt: "2026-06-15T00:01:00.000Z",
      now: new Date("2026-06-15T00:01:30.000Z"),
      dryRun: true,
    });

    expect(result).toMatchObject({
      fetchedGames: 1,
      insertedSnapshots: 0,
      skippedSnapshots: 1,
      postStartSkippedSnapshots: 1,
      missingMoneylineSnapshots: 0,
      dryRun: true,
    });
    expect(fromMock).not.toHaveBeenCalledWith(
      "game_prediction_market_odds_snapshots",
    );
  });

  it("rejects backdated capture timestamps for live ESPN ingestion", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      ingestEspnNhlOddsSnapshots({
        client: { from: vi.fn() } as any,
        dates: ["2026-06-14"],
        capturedAt: "2026-06-14T12:00:00.000Z",
        now: new Date("2026-06-15T12:00:00.000Z"),
        dryRun: true,
      }),
    ).rejects.toThrow(/backdated or future capture timestamps/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("converts persisted odds snapshots to the page payload shape", () => {
    expect(
      marketOddsSnapshotRowToEspnGameOdds({
        game_id: 1,
        espn_game_id: "espn-1",
        provider: "DraftKings",
        captured_at: "2026-04-27T12:00:00.000Z",
        requested_date: "2026-04-28",
        game_date: "2026-04-28",
        event_start_at: "2026-04-28T23:00:00.000Z",
        home_team_abbreviation: "BOS",
        away_team_abbreviation: "MTL",
        home_moneyline: -130,
        away_moneyline: 110,
        home_spread_line: -1.5,
        home_spread_odds: 180,
        away_spread_line: 1.5,
        away_spread_odds: -220,
        total_line: 5.5,
        over_odds: -105,
        under_odds: -115,
        source_payload: {
          name: "Montreal Canadiens at Boston Bruins",
          date: "2026-04-28T23:00:00.000Z",
        },
        metadata: { status: "Scheduled" },
      } as any),
    ).toEqual({
      gameId: "espn-1",
      requestedDate: "2026-04-28",
      localDate: "2026-04-28",
      name: "Montreal Canadiens at Boston Bruins",
      date: "2026-04-28T23:00:00.000Z",
      status: "Scheduled",
      homeTeam: "BOS",
      awayTeam: "MTL",
      provider: "DraftKings",
      moneyline: { home: "-130", away: "+110" },
      spread: {
        home: { line: "-1.5", odds: "+180" },
        away: { line: "+1.5", odds: "-220" },
      },
      total: {
        over: { line: "o5.5", odds: "-105" },
        under: { line: "u5.5", odds: "-115" },
      },
    });
  });

  it("prefers persisted odds snapshots over live ESPN rows for the same game", () => {
    const live = {
      gameId: "live",
      requestedDate: "2026-04-28",
      localDate: "2026-04-28",
      name: null,
      date: null,
      status: "Scheduled",
      homeTeam: "BOS",
      awayTeam: "MTL",
      provider: "ESPN BET",
      moneyline: { home: "-125", away: "+105" },
      spread: {
        home: { line: "-1.5", odds: "+190" },
        away: { line: "+1.5", odds: "-230" },
      },
      total: {
        over: { line: "o5.5", odds: "-110" },
        under: { line: "u5.5", odds: "-110" },
      },
    };
    const persisted = {
      ...live,
      gameId: "persisted",
      provider: "DraftKings",
      moneyline: { home: "-130", away: "+110" },
    };

    expect(
      mergeEspnOddsPreferPersisted({
        live: [live],
        persisted: [persisted],
      }),
    ).toEqual([persisted]);
  });

  it("builds source provenance rows for ingested odds snapshots", () => {
    const rows = buildMarketOddsSourceProvenanceRows([
      {
        game_id: 1,
        espn_game_id: "espn-1",
        provider: "DraftKings",
        captured_at: "2026-04-27T12:00:00.000Z",
        requested_date: "2026-04-28",
        game_date: "2026-04-28",
        event_start_at: "2026-04-28T00:00:00.000Z",
        home_team_id: 10,
        away_team_id: 20,
        home_team_abbreviation: "BOS",
        away_team_abbreviation: "MTL",
        home_moneyline: -130,
        away_moneyline: 110,
        home_market_no_vig_probability: 0.55,
        away_market_no_vig_probability: 0.45,
        market_overround: 0.04,
        source_url: "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?dates=20260428",
        source_payload: {},
        provenance: {},
        metadata: {},
      },
    ] as any);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      snapshot_date: "2026-04-28",
      source_type: "game_prediction_market_odds",
      entity_type: "game",
      entity_id: 1,
      game_id: 1,
      source_name: "espn_site_api_market_odds",
      status: "observed",
      observed_at: "2026-04-27T12:00:00.000Z",
      freshness_expires_at: "2026-04-28T00:00:00.000Z",
      payload: {
        provider: "DraftKings",
        homeMoneyline: -130,
        awayMoneyline: 110,
        homeMarketNoVigProbability: 0.55,
      },
      metadata: {
        oddsSnapshotSource: "game_prediction_market_odds_snapshots",
        captureRecordedAt: "2026-04-27T12:00:00.000Z",
      },
    });
  });

  it("expires observed source provenance at time-only puck drop", () => {
    const rows = buildMarketOddsSourceProvenanceRows([
      {
        game_id: 1,
        espn_game_id: "espn-1",
        provider: "DraftKings",
        captured_at: "2026-01-10T15:00:00.000Z",
        requested_date: "2026-01-10",
        game_date: "2026-01-10",
        event_start_at: "19:00:00",
        home_team_id: 10,
        away_team_id: 20,
        home_team_abbreviation: "BOS",
        away_team_abbreviation: "MTL",
        home_moneyline: -130,
        away_moneyline: 110,
        home_market_no_vig_probability: 0.55,
        away_market_no_vig_probability: 0.45,
        market_overround: 0.04,
        source_url: "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?dates=20260110",
        source_payload: {},
        provenance: {},
        metadata: {},
      },
    ] as any);

    expect(rows[0]).toMatchObject({
      freshness_expires_at: "2026-01-10T19:00:00.000Z",
      metadata: {
        eventStartAt: "2026-01-10T19:00:00.000Z",
      },
    });
  });

  it("builds rejected source provenance rows for mapped but unusable odds", () => {
    const rows = buildRejectedMarketOddsSourceProvenanceRows([
      {
        capturedAt: "2026-04-28T00:05:00.000Z",
        captureRecordedAt: "2026-04-28T00:05:30.000Z",
        rejectionReason: "post_start_capture",
        game: {
          id: 1,
          date: "2026-04-27",
          startTime: "2026-04-28T00:00:00.000Z",
          homeTeamId: 10,
          awayTeamId: 20,
        },
        odds: {
          gameId: "espn-1",
          requestedDate: "2026-04-27",
          localDate: "2026-04-27",
          name: "Away at Home",
          date: "2026-04-28T00:00:00.000Z",
          status: "Scheduled",
          homeTeam: "BOS",
          awayTeam: "MTL",
          provider: "DraftKings",
          moneyline: { home: "-130", away: "110" },
          spread: {
            home: { line: null, odds: null },
            away: { line: null, odds: null },
          },
          total: {
            over: { line: null, odds: null },
            under: { line: null, odds: null },
          },
        },
      },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      snapshot_date: "2026-04-27",
      source_type: "game_prediction_market_odds",
      entity_type: "game",
      entity_id: 1,
      game_id: 1,
      source_name: ESPN_MARKET_ODDS_REJECTED_SOURCE_NAME,
      status: "rejected",
      observed_at: "2026-04-28T00:05:00.000Z",
      freshness_expires_at: "2026-04-28T00:00:00.000Z",
      metadata: {
        rejectionReason: "post_start_capture",
        canonicalObservedSourceName: "espn_site_api_market_odds",
        captureRecordedAt: "2026-04-28T00:05:30.000Z",
      },
    });
  });

  it("expires rejected live source provenance at time-only puck drop", () => {
    const rows = buildRejectedMarketOddsSourceProvenanceRows([
      {
        capturedAt: "2026-01-10T20:00:00.000Z",
        captureRecordedAt: "2026-01-10T20:00:30.000Z",
        rejectionReason: "post_start_capture",
        game: {
          id: 1,
          date: "2026-01-10",
          startTime: "19:00:00",
          homeTeamId: 10,
          awayTeamId: 20,
        },
        odds: {
          gameId: "espn-1",
          requestedDate: "2026-01-10",
          localDate: "2026-01-10",
          name: "Away at Home",
          date: "19:00:00",
          status: "Scheduled",
          homeTeam: "BOS",
          awayTeam: "MTL",
          provider: "DraftKings",
          moneyline: { home: "-130", away: "110" },
          spread: {
            home: { line: null, odds: null },
            away: { line: null, odds: null },
          },
          total: {
            over: { line: null, odds: null },
            under: { line: null, odds: null },
          },
        },
      },
    ]);

    expect(rows[0]).toMatchObject({
      freshness_expires_at: "2026-01-10T19:00:00.000Z",
      metadata: {
        eventStartAt: "2026-01-10T19:00:00.000Z",
      },
    });
  });

  it("expires rejected historical import provenance at time-only puck drop", () => {
    const rows = buildHistoricalMarketOddsImportRejectedProvenanceRows([
      {
        importedAt: "2026-06-15T12:00:00.000Z",
        importBatchId: "market-import-2026-06-15",
        rejectionReason: "post_start_capture",
        game: {
          id: 1,
          date: "2026-01-10",
          startTime: "19:00:00",
          homeTeamId: 10,
          awayTeamId: 20,
        },
        row: {
          gameId: 1,
          provider: "DraftKings",
          capturedAt: "2026-01-10T20:00:00.000Z",
          sourceUrl: "https://example.com/odds/game-1",
          homeMoneyline: "-130",
          awayMoneyline: "+110",
          metadata: {
            historical_market_odds_import_file: {
              fileName: "odds.csv",
              sha256: "a".repeat(64),
              bytes: 128,
              format: "csv",
            },
          },
        },
      },
    ]);

    expect(rows[0]).toMatchObject({
      freshness_expires_at: "2026-01-10T19:00:00.000Z",
      metadata: {
        eventStartAt: "2026-01-10T19:00:00.000Z",
        rowMetadata: {
          historical_market_odds_import_file: {
            fileName: "odds.csv",
            sha256: "a".repeat(64),
            bytes: 128,
            format: "csv",
          },
        },
      },
    });
  });

  it("imports historical market odds only when captured before puck drop", async () => {
    const insertSnapshotsMock = vi.fn().mockResolvedValue({ error: null });
    const upsertProvenanceMock = vi.fn().mockResolvedValue({ error: null });
    const fromMock = vi.fn((table: string) => {
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 1,
                  date: "2026-01-10",
                  startTime: "19:00:00",
                  homeTeamId: 10,
                  awayTeamId: 20,
                },
                {
                  id: 2,
                  date: "2026-01-11",
                  startTime: "2026-01-11T23:00:00.000Z",
                  homeTeamId: 10,
                  awayTeamId: 20,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 10, abbreviation: "BOS" },
                { id: 20, abbreviation: "MTL" },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "game_prediction_market_odds_snapshots") {
        return { insert: insertSnapshotsMock };
      }
      if (table === "source_provenance_snapshots") {
        return { upsert: upsertProvenanceMock };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await importHistoricalMarketOddsSnapshots({
      client: { from: fromMock } as any,
      importedAt: "2026-06-15T12:00:00.000Z",
      importBatchId: "market-import-2026-06-15",
      expectedGameIds: [1],
      dryRun: false,
      rows: [
        {
          gameId: 1,
          provider: "DraftKings",
          capturedAt: "2026-01-10T15:00:00.000Z",
          sourceUrl: "https://example.com/odds/game-1",
          homeMoneyline: "-130",
          awayMoneyline: "+110",
          requestedDate: "2026-01-10",
          sourcePayload: { archived: true },
        },
        {
          gameId: 2,
          provider: "DraftKings",
          capturedAt: "2026-01-11T23:05:00.000Z",
          sourceUrl: "https://example.com/odds/game-2",
          homeMoneyline: "-120",
          awayMoneyline: "+100",
        },
      ],
    });

    expect(result).toMatchObject({
      importBatchId: "market-import-2026-06-15",
      requestedRows: 2,
      candidateSnapshots: 1,
      importedSnapshots: 1,
      rowsInserted: 1,
      skippedSnapshots: 1,
      postStartRejectedRows: 1,
      provenanceRows: 2,
      rejectedProvenanceRows: 1,
      dryRun: false,
      blocked: false,
      blockingReasons: [],
      rejectionReasons: { post_start_capture: 1 },
      preflight: {
        expectedGames: 1,
        rowGameIds: 2,
        matchedExpectedGames: 1,
        candidateSnapshotGames: 1,
        missingExpectedGameIds: [],
        missingExpectedGameIdCount: 0,
        missingExpectedGameIdsTruncated: false,
        coveragePct: 1,
        warnings: [],
      },
    });
    expect(insertSnapshotsMock).toHaveBeenCalledWith([
      expect.objectContaining({
        game_id: 1,
        provider: "DraftKings",
        captured_at: "2026-01-10T15:00:00.000Z",
        event_start_at: "2026-01-10T19:00:00.000Z",
        home_team_abbreviation: "BOS",
        away_team_abbreviation: "MTL",
        home_moneyline: -130,
        away_moneyline: 110,
        home_market_no_vig_probability: expect.any(Number),
        source_url: "https://example.com/odds/game-1",
        metadata: expect.objectContaining({
          import_source_name: HISTORICAL_MARKET_ODDS_IMPORT_SOURCE_NAME,
          import_recorded_at: "2026-06-15T12:00:00.000Z",
          import_batch_id: "market-import-2026-06-15",
        }),
        provenance: expect.objectContaining({
          import_batch_id: "market-import-2026-06-15",
        }),
      }),
    ]);
    const provenanceRows = upsertProvenanceMock.mock.calls[0]?.[0] ?? [];
    expect(provenanceRows).toHaveLength(2);
    expect(provenanceRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          game_id: 1,
          source_name: HISTORICAL_MARKET_ODDS_IMPORT_SOURCE_NAME,
          status: "observed",
          observed_at: "2026-01-10T15:00:00.000Z",
          metadata: expect.objectContaining({
            importBatchId: "market-import-2026-06-15",
          }),
        }),
        expect.objectContaining({
          game_id: 2,
          source_name: HISTORICAL_MARKET_ODDS_IMPORT_REJECTED_SOURCE_NAME,
          status: "rejected",
          observed_at: "2026-01-11T23:05:00.000Z",
          metadata: expect.objectContaining({
            rejectionReason: "post_start_capture",
            importBatchId: "market-import-2026-06-15",
          }),
        }),
      ]),
    );
  });

  it("blocks non-dry-run historical market odds imports with incomplete expected coverage", async () => {
    const insertSnapshotsMock = vi.fn().mockResolvedValue({ error: null });
    const upsertProvenanceMock = vi.fn().mockResolvedValue({ error: null });
    const fromMock = vi.fn((table: string) => {
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 1,
                  date: "2026-01-10",
                  startTime: "2026-01-10T23:00:00.000Z",
                  homeTeamId: 10,
                  awayTeamId: 20,
                },
                {
                  id: 2,
                  date: "2026-01-11",
                  startTime: "2026-01-11T23:00:00.000Z",
                  homeTeamId: 10,
                  awayTeamId: 20,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 10, abbreviation: "BOS" },
                { id: 20, abbreviation: "MTL" },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "game_prediction_market_odds_snapshots") {
        return { insert: insertSnapshotsMock };
      }
      if (table === "source_provenance_snapshots") {
        return { upsert: upsertProvenanceMock };
      }
      throw new Error(`Unexpected table ${table}`);
    });

    const result = await importHistoricalMarketOddsSnapshots({
      client: { from: fromMock } as any,
      importedAt: "2026-06-15T12:00:00.000Z",
      expectedGameIds: [1, 2],
      dryRun: false,
      rows: [
        {
          gameId: 1,
          provider: "DraftKings",
          capturedAt: "2026-01-10T15:00:00.000Z",
          sourceUrl: "https://example.com/odds/game-1",
          homeMoneyline: "-130",
          awayMoneyline: "+110",
        },
      ],
    });

    expect(result).toMatchObject({
      candidateSnapshots: 1,
      importedSnapshots: 0,
      rowsInserted: 0,
      provenanceRows: 0,
      dryRun: false,
      blocked: true,
      blockingReasons: [
        "historical_market_odds_import_incomplete_expected_coverage",
      ],
      preflight: {
        expectedGames: 2,
        candidateSnapshotGames: 1,
        missingExpectedGameIds: [2],
        missingExpectedGameIdCount: 1,
        coveragePct: 0.5,
        warnings: ["historical_market_odds_import_missing_expected_games"],
      },
    });
    expect(insertSnapshotsMock).not.toHaveBeenCalled();
    expect(upsertProvenanceMock).not.toHaveBeenCalled();
  });

  it("rejects historical market odds captured after a time-only game start", async () => {
    const fromMock = vi.fn((table: string) => {
      if (table === "games") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 1,
                  date: "2026-01-10",
                  startTime: "19:00:00",
                  homeTeamId: 10,
                  awayTeamId: 20,
                },
              ],
              error: null,
            }),
          })),
        };
      }
      if (table === "teams") {
        return {
          select: vi.fn(() => ({
            in: vi.fn().mockResolvedValue({
              data: [
                { id: 10, abbreviation: "BOS" },
                { id: 20, abbreviation: "MTL" },
              ],
              error: null,
            }),
          })),
        };
      }
      return { insert: vi.fn().mockResolvedValue({ error: null }) };
    });

    const result = await importHistoricalMarketOddsSnapshots({
      client: { from: fromMock } as any,
      importedAt: "2026-06-15T12:00:00.000Z",
      expectedGameIds: [1],
      dryRun: true,
      rows: [
        {
          gameId: 1,
          provider: "DraftKings",
          capturedAt: "2026-01-10T20:00:00.000Z",
          sourceUrl: "https://example.com/odds/game-1",
          homeMoneyline: "-130",
          awayMoneyline: "+110",
        },
      ],
    });

    expect(result).toMatchObject({
      candidateSnapshots: 0,
      importedSnapshots: 0,
      skippedSnapshots: 1,
      postStartRejectedRows: 1,
      rejectionReasons: { post_start_capture: 1 },
      preflight: {
        expectedGames: 1,
        candidateSnapshotGames: 0,
        missingExpectedGameIds: [1],
        missingExpectedGameIdCount: 1,
      },
    });
  });
});

describe("ESPN team labels", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const TEAMS = [
    { id: 1, abbreviation: "NJD" }, { id: 3, abbreviation: "NYR" }, { id: 6, abbreviation: "BOS" },
    { id: 8, abbreviation: "MTL" }, { id: 10, abbreviation: "TOR" }, { id: 14, abbreviation: "TBL" },
    { id: 22, abbreviation: "EDM" }, { id: 26, abbreviation: "LAK" }, { id: 28, abbreviation: "SJS" },
    { id: 53, abbreviation: "ARI" }, { id: 55, abbreviation: "SEA" },
    // Both Utah clubs share one abbreviation, as in production.
    { id: 68, abbreviation: "UTA" }, { id: 59, abbreviation: "UTA" },
  ];
  type Game = { id: number; date: string; startTime: string; homeTeamId: number; awayTeamId: number };

  const event = (id: string, date: string, away: string, home: string) => ({
    id, date, name: `${away} at ${home}`, status: { type: { description: "Scheduled" } },
    competitions: [{
      competitors: [
        { homeAway: "home", team: { abbreviation: home } },
        { homeAway: "away", team: { abbreviation: away } },
      ],
      odds: [{ provider: { displayName: "DraftKings" }, moneyline: {
        home: { close: { odds: "-120" } }, away: { close: { odds: "+100" } },
      } }],
    }],
  });
  const stubEspn = (events: unknown[]) =>
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ events }) })));

  async function ingest(events: unknown[], games: Game[], options: { teams?: typeof TEAMS; date?: string } = {}) {
    stubEspn(events);
    const teams = options.teams ?? TEAMS;
    const inserts: any[] = [];
    const provenance: any[] = [];
    const from = vi.fn((table: string) => {
      if (table === "teams") return { select: () => ({ in: async (_: string, labels: string[]) => ({
        data: teams.filter((team) => labels.includes(team.abbreviation)), error: null }) }) };
      if (table === "games") return { select: () => ({ in: async (_: string, dates: string[]) => ({
        data: games.filter((game) => dates.includes(game.date)), error: null }) }) };
      if (table === "game_prediction_market_odds_snapshots") return { insert: async (rows: any[]) => {
        inserts.push(...rows); return { error: null }; } };
      return { upsert: async (rows: any[]) => { provenance.push(...rows); return { error: null }; } };
    });
    const date = options.date ?? games[0]!.date;
    const at = new Date(`${date}T15:00:00.000Z`);
    const result = await ingestEspnNhlOddsSnapshots({ client: { from } as any, dates: [date], now: at });
    return { result, inserts, provenance };
  }

  // Real 2026-27 schedule rows for the four labels observed on ESPN's scoreboard.
  it.each([
    ["LA", "LAK", "TOR", { id: 2026020347, date: "2026-11-19", startTime: "2026-11-20T00:00:00Z", homeTeamId: 10, awayTeamId: 26 }],
    ["TB", "TBL", "EDM", { id: 2026020349, date: "2026-11-19", startTime: "2026-11-20T00:30:00Z", homeTeamId: 14, awayTeamId: 22 }],
    ["SJ", "SJS", "SEA", { id: 2026020372, date: "2026-11-21", startTime: "2026-11-22T03:00:00Z", homeTeamId: 28, awayTeamId: 55 }],
    ["NJ", "NJD", "MTL", { id: 2026020345, date: "2026-11-18", startTime: "2026-11-19T00:30:00Z", homeTeamId: 1, awayTeamId: 8 }],
  ])("stores a game ESPN labels %s under %s and keeps the raw label in provenance", async (raw, canonical, other, game) => {
    const rawIsHome = TEAMS.find((team) => team.abbreviation === canonical)!.id === game.homeTeamId;
    const [away, home] = rawIsHome ? [other, raw] : [raw, other];
    const { result, inserts, provenance } = await ingest([event("401", game.startTime, away, home)], [game]);

    expect(result).toMatchObject({ insertedSnapshots: 1, unmappedGames: 0, unmappedTeamLabels: {} });
    expect(inserts[0]).toMatchObject({
      game_id: game.id, home_team_id: game.homeTeamId, away_team_id: game.awayTeamId,
      home_team_abbreviation: rawIsHome ? canonical : other,
      away_team_abbreviation: rawIsHome ? other : canonical,
      provenance: { source_team_labels: { home, away } },
    });
    expect(provenance[0].metadata.sourceTeamLabels).toEqual({ home, away });
  });

  it("leaves labels that already match ours unchanged, with no extra public field", async () => {
    const labels = ["ANA", "BOS", "BUF", "CAR", "CBJ", "CGY", "CHI", "COL", "DAL", "DET", "EDM", "FLA", "LAK", "MIN", "MTL", "NJD",
      "NSH", "NYI", "NYR", "OTT", "PHI", "PIT", "SEA", "SJS", "STL", "TBL", "TOR", "UTA", "VAN", "VGK", "WPG", "WSH"];
    stubEspn(labels.map((label, index) => event(String(index), "2026-11-03T23:00:00Z", label, labels[(index + 1) % labels.length]!)));
    const odds = await fetchEspnNhlOdds(["2026-11-03"]);

    expect(odds.map((game) => game.awayTeam)).toEqual(labels);
    expect(new Set(odds.map((game) => game.awayTeam)).size).toBe(32);
    expect(odds.every((game) => !("sourceTeamLabels" in game))).toBe(true);
  });

  it("never merges two teams that play on the same day", async () => {
    stubEspn([
      event("1", "2026-11-05T03:00:00Z", "SJ", "LA"),
      event("2", "2026-11-05T00:30:00Z", "TB", "NJ"),
      event("3", "2026-11-05T00:00:00Z", "NYR", "BOS"),
    ]);
    const odds = await fetchEspnNhlOdds(["2026-11-04"]);
    expect(odds.map((game) => [game.awayTeam, game.homeTeam])).toEqual([["SJS", "LAK"], ["TBL", "NJD"], ["NYR", "BOS"]]);
  });

  // The Arizona and Utah labels here are ours; no earlier-season ESPN payload is retained.
  it.each([
    ["2023-24 Arizona", "ARI", 53, 2023020500, "2023-12-15"],
    ["2024-25 Utah", "UTA", 59, 2024020500, "2024-12-15"],
    ["2025-26 Utah", "UTA", 68, 2025020500, "2025-12-15"],
    ["2026-27 Utah", "UTA", 68, 2026020236, "2026-11-03"],
  ])("maps %s to the club in that season's game, whatever order the team rows arrive in", async (_, label, id, gameId, date) => {
    const game = { id: gameId, date, startTime: `${date}T23:00:00Z`, homeTeamId: 10, awayTeamId: id };
    for (const teams of [TEAMS, [...TEAMS].reverse()]) {
      const { result, inserts } = await ingest([event("401", game.startTime, label, "TOR")], [game], { teams });
      expect(result.unmappedGames).toBe(0);
      expect(inserts).toMatchObject([{ game_id: gameId, away_team_id: id, away_team_abbreviation: label }]);
    }
  });

  it.each([
    ["no Utah game that day", [{ id: 2026020238, homeTeamId: 14, awayTeamId: 22 }]],
    ["a Utah game against another club", [{ id: 2026020251, homeTeamId: 8, awayTeamId: 68 }]],
    ["games for both Utah clubs", [{ id: 1, homeTeamId: 10, awayTeamId: 59 }, { id: 2, homeTeamId: 10, awayTeamId: 68 }]],
    ["two games between the same clubs", [{ id: 1, homeTeamId: 10, awayTeamId: 68 }, { id: 2, homeTeamId: 10, awayTeamId: 68 }]],
  ])("leaves Utah odds unmapped and counted with %s", async (_, rows) => {
    const games = rows.map((row) => ({ ...row, date: "2026-11-03", startTime: "2026-11-03T23:00:00Z" }));
    for (const teams of [TEAMS, [...TEAMS].reverse()]) {
      const { result, inserts } = await ingest([event("401", "2026-11-03T23:00:00Z", "UTA", "TOR")], games, { teams });
      expect(inserts).toEqual([]);
      expect(result).toMatchObject({ unmappedGames: 1, unmappedTeamLabels: {} });
    }
  });

  it("stores Utah under the scheduled club id and merges that row with the live one", async () => {
    const game = { id: 2026020236, date: "2026-11-03", startTime: "2026-11-03T23:00:00Z", homeTeamId: 10, awayTeamId: 68 };
    const { inserts } = await ingest([event("401", game.startTime, "UTA", "TOR")], [game]);
    expect(inserts).toMatchObject([{ game_id: game.id, home_team_id: 10, away_team_id: 68 }]);
    const live = await fetchEspnNhlOdds([game.date]);
    const persisted = marketOddsSnapshotRowToEspnGameOdds(inserts[0]);
    expect(persisted).toMatchObject({ gameId: live[0]!.gameId, awayTeam: live[0]!.awayTeam, homeTeam: live[0]!.homeTeam });
    expect(mergeEspnOddsPreferPersisted({ live, persisted: [persisted] })).toEqual([persisted]);
  });

  it("does not turn an Arizona label into Utah", async () => {
    const game = { id: 2026020236, date: "2026-11-03", startTime: "2026-11-03T23:00:00Z", homeTeamId: 10, awayTeamId: 68 };
    const { result, inserts } = await ingest([event("401", game.startTime, "ARI", "TOR")], [game]);
    expect(inserts).toEqual([]);
    expect(result).toMatchObject({ unmappedGames: 1, unmappedTeamLabels: {} });
  });

  it("keeps unproven labels unmapped and counts each one", async () => {
    const game = { id: 2026020236, date: "2026-11-03", startTime: "2026-11-03T23:00:00Z", homeTeamId: 10, awayTeamId: 68 };
    const { result, inserts } = await ingest([
      event("401", game.startTime, "UTAH", "TOR"),
      event("402", game.startTime, "constructor", "UTAH"),
    ], [game]);
    expect(inserts).toEqual([]);
    expect(result).toMatchObject({ unmappedGames: 2, unmappedTeamLabels: { UTAH: 2, constructor: 1 } });
  });

  it("returns one game when a live LA row meets a stored LAK row, and keeps the stored odds", async () => {
    stubEspn([event("401", "2026-11-18T00:00:00Z", "LA", "BOS")]);
    const [live] = await fetchEspnNhlOdds(["2026-11-17"]);
    expect(live).toMatchObject({ awayTeam: "LAK", sourceTeamLabels: { home: "BOS", away: "LA" } });
    const persisted = marketOddsSnapshotRowToEspnGameOdds({
      game_id: 2026020333, espn_game_id: "401", requested_date: "2026-11-17", game_date: "2026-11-17",
      home_team_abbreviation: "BOS", away_team_abbreviation: "LAK", home_moneyline: -150, away_moneyline: 130,
      provider: "DraftKings", source_payload: {}, metadata: {},
    } as any);
    expect(mergeEspnOddsPreferPersisted({ live: [live!], persisted: [persisted] })).toEqual([persisted]);
  });
});
