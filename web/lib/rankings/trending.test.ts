import { beforeEach, describe, expect, it, vi } from "vitest";

const { buildContextualRankingsSurfacesMock } = vi.hoisted(() => ({
  buildContextualRankingsSurfacesMock: vi.fn(),
}));

vi.mock("./rankingQueries", () => ({
  buildContextualRankingsSurfaces: buildContextualRankingsSurfacesMock,
}));

import {
  buildTrendingSurface,
  buildOpportunitySignals,
  OPPORTUNITY_SIGNAL_CONTRACTS,
  parseTrendingRequest,
} from "./trending";
import type {
  ContextualRankingApiRow,
  ContextualRankingsRequest,
  ContextualRankingsResponse,
} from "./rankingTypes";

function row(args: {
  id: number;
  name: string;
  metric: ContextualRankingsRequest["metric"];
  value: number;
  percentile: number;
  toiPerGameSeconds: number;
}): ContextualRankingApiRow {
  return {
    entity: {
      id: args.id,
      name: args.name,
      position: "C",
      positionGroup: "forward",
      imageUrl: null,
    },
    team: {
      id: 1,
      abbreviation: "TST",
      name: "Test Team",
    },
    deployment: {
      ev: "L2",
      pp: "PP1",
      pk: null,
      confidence: "medium",
    },
    sample: {
      gamesPlayed: 10,
      toiSeconds: args.toiPerGameSeconds * 10,
      toiPerGameSeconds: args.toiPerGameSeconds,
      confidence: "high",
      minimumSampleMet: true,
    },
    metric: {
      key: args.metric,
      value: args.value,
      formattedValue: args.value.toFixed(2),
      rawRank: 1,
      percentile: args.percentile,
      qualifiedPeerCount: 10,
    },
    peerGroup: {
      type: "all_skaters",
      key: "all",
    },
    tags: ["L2", "PP1"],
    warnings: [],
    explanationItems: [],
  };
}

function response(args: {
  request: ContextualRankingsRequest;
  rows: ContextualRankingApiRow[];
}): ContextualRankingsResponse {
  return {
    success: true,
    request: args.request,
    rankings: args.rows,
    meta: {
      generatedAt: "2026-06-08T00:00:00.000Z",
      snapshotDate: "2026-04-16",
      snapshotUpdatedAt: "2026-04-16T06:00:00.000Z",
      latestAvailableSnapshotDate: "2026-04-16",
      snapshotSelectionReason: "latest_available",
      sourceTable: "rolling_player_game_metrics",
      metric: {
        key: args.request.metric,
        displayName: args.request.metric,
        availabilityStatus: "available",
        higherIsBetter: true,
        description: null,
        formulaDescription: null,
        applicableStrengthStates: [args.request.strength],
        denominatorKey: null,
        denominatorDescription: null,
        sampleRequirements: null,
        methodologyVersion: null,
        methodologyUpdatedAt: null,
        sourceQualityFlags: [],
      },
      unavailable: false,
      rowCount: args.rows.length,
      limit: null,
      message: null,
    },
  };
}

describe("trending", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildContextualRankingsSurfacesMock.mockImplementation(
      async (request: ContextualRankingsRequest, metricKeys: string[]) => {
        const surfaces = new Map();
        for (const metricKey of metricKeys) {
          const metricRequest = { ...request, metric: metricKey as any };
          const rows =
            request.window === "last5"
              ? [
                  row({
                    id: 1,
                    name: "Rising Player",
                    metric: metricRequest.metric,
                    value: 4,
                    percentile: 90,
                    toiPerGameSeconds: 900,
                  }),
                  row({
                    id: 2,
                    name: "Falling Player",
                    metric: metricRequest.metric,
                    value: 1,
                    percentile: 35,
                    toiPerGameSeconds: 500,
                  }),
                ]
              : request.window === "last20"
                ? [
                    row({
                      id: 1,
                      name: "Rising Player",
                      metric: metricRequest.metric,
                      value: 2,
                      percentile: 50,
                      toiPerGameSeconds: 700,
                    }),
                    row({
                      id: 2,
                      name: "Falling Player",
                      metric: metricRequest.metric,
                      value: 3,
                      percentile: 80,
                      toiPerGameSeconds: 650,
                    }),
                  ]
                : [
                    row({
                      id: 1,
                      name: "Rising Player",
                      metric: metricRequest.metric,
                      value: 2.5,
                      percentile: 55,
                      toiPerGameSeconds: 720,
                    }),
                    row({
                      id: 2,
                      name: "Falling Player",
                      metric: metricRequest.metric,
                      value: 2.5,
                      percentile: 70,
                      toiPerGameSeconds: 640,
                    }),
                  ];
          surfaces.set(metricKey, response({ request: metricRequest, rows }));
        }
        return surfaces;
      },
    );
  });

  it("parses trending filters without requiring new data sources", () => {
    const request = parseTrendingRequest({
      entity: "skaters",
      season: "20252026",
      position: "F",
      deployment: "L2",
      strength: "5v5",
      min_gp: "3",
      min_toi: "120",
      metrics: "points_per_60,goals_per_60",
      sort_direction: "asc",
      limit: "10",
    });

    expect(request).toMatchObject({
      season: 20252026,
      position: "F",
      deployment: "L2",
      strength: "5v5",
      minGp: 3,
      minToiSeconds: 120,
      metricKeys: ["points_per_60", "goals_per_60"],
      sortDirection: "asc",
      limit: 10,
    });
  });

  it("sorts rows by last-5 versus last-20 percentile movement", async () => {
    const response = await buildTrendingSurface(
      parseTrendingRequest({
        entity: "skaters",
        season: "20252026",
        strength: "5v5",
        metrics: "points_per_60",
      }),
    );

    expect(
      buildContextualRankingsSurfacesMock.mock.calls.map(
        ([request]) => (request as ContextualRankingsRequest).window,
      ),
    ).toEqual(["season", "last20", "last10", "last5"]);
    expect(response.rows.map((entry) => entry.entity.name)).toEqual([
      "Rising Player",
      "Falling Player",
    ]);
    expect(response.rows[0]).toMatchObject({
      trendScore: 40,
      primaryDeltaLast5VsLast20: 40,
      toiTrend: {
        last5Seconds: 900,
        last20Seconds: 700,
        deltaLast5VsLast20Seconds: 200,
      },
      opportunitySignals: [
        expect.objectContaining({
          type: "toi_up",
          severity: "high",
          sourceState: "available",
        }),
      ],
      sourceState: "available",
    });
    expect(response.meta.opportunitySignalContracts).toEqual(
      OPPORTUNITY_SIGNAL_CONTRACTS,
    );
  });

  it("uses the actual last20 sample for each opportunity, never the context or another metric row", async () => {
    const counts: Record<string, (number | null)[]> = {
      points_per_60: [10, 20, null],
      shot_attempts_per_60: [12, 20, null],
    };
    buildContextualRankingsSurfacesMock.mockImplementation(async (request: ContextualRankingsRequest, metricKeys: string[]) =>
      new Map(metricKeys.map((metricKey) => {
        const current = request.window === "last5";
        const rows = [1, 2, 3].map((id) => {
          const fixture = row({id, name: "Invented " + id, metric: metricKey as ContextualRankingsRequest["metric"],
            value: current ? 4 : 2, percentile: current ? 90 : 50, toiPerGameSeconds: current ? 900 : 700});
          fixture.sample.gamesPlayed = request.window === "last20" ? counts[metricKey][id - 1] : current ? 5 : 30;
          return fixture;
        });
        return [metricKey, response({ request: {...request, metric: metricKey as ContextualRankingsRequest["metric"]}, rows })];
      })),
    );
    const result = await buildTrendingSurface(parseTrendingRequest({entity:"skaters", season:"20252026", strength:"5v5", metrics:"points_per_60,shot_attempts_per_60"}));
    const signal = (id: number, type: string) => result.rows.find(r => r.entity.id === id)?.opportunitySignals.find(s => s.type === type)?.evidence;
    expect(signal(1,"toi_up")).toContain("in all of the last 10 games");
    expect(signal(1,"shot_volume_spike")).toContain("in all of the last 12 games");
    expect(signal(2,"toi_up")).toContain("in all of the last 20 games");
    expect(signal(2,"shot_volume_spike")).toContain("in all of the last 20 games");
    expect(signal(3,"toi_up")).toContain("in up to 20 games");
    expect(signal(3,"shot_volume_spike")).toContain("in up to 20 games");
    expect(result.rows.map(r=>r.trendScore)).toEqual([40,40,40]);
    expect(result.rows.every(r=>r.sample.gamesPlayed===5)).toBe(true);
  });

  it("builds typed opportunity signals with source-pending contracts for unsupported histories", () => {
    const signals = buildOpportunitySignals({
      toiTrend: {
        seasonSeconds: 700,
        last20Seconds: 650,
        last10Seconds: 760,
        last5Seconds: 780,
        deltaLast5VsLast20Seconds: 130,
      },
      metrics: [
        {
          metricKey: "shot_attempts_per_60",
          label: "Shot Attempts/60",
          shortLabel: "Shot Attempts/60",
          season: null,
          last20: {
            value: 12,
            formattedValue: "12.00",
            percentile: 50,
            rank: 20,
          },
          last10: null,
          last5: {
            value: 18,
            formattedValue: "18.00",
            percentile: 81,
            rank: 4,
          },
          deltaLast5VsLast20: 31,
          deltaLast5VsSeason: null,
        },
      ],
    });

    expect(signals).toEqual([
      expect.objectContaining({
        type: "toi_up",
        severity: "high",
        evidence: expect.stringContaining("+130s"),
      }),
      expect.objectContaining({
        type: "shot_volume_spike",
        severity: "high",
        delta: 31,
      }),
    ]);
    expect(OPPORTUNITY_SIGNAL_CONTRACTS).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "toi_up", sourceState: "available" }),
        expect.objectContaining({ type: "usage_drop", sourceState: "available" }),
        expect.objectContaining({
          type: "shot_volume_spike",
          sourceState: "available",
        }),
        expect.objectContaining({
          type: "pp1_promotion",
          sourceState: "source_pending",
        }),
        expect.objectContaining({
          type: "goalie_starter_share_rising",
          sourceState: "source_pending",
        }),
        expect.objectContaining({
          type: "team_pp_unit_concentration_change",
          sourceState: "source_pending",
        }),
      ]),
    );
    expect(OPPORTUNITY_SIGNAL_CONTRACTS.map((contract) => contract.type)).toEqual([
      "toi_up",
      "usage_drop",
      "shot_volume_spike",
      "pp1_promotion",
      "pp2_to_pp1_threat",
      "line_promotion",
      "pair_promotion",
      "goalie_starter_share_rising",
      "goalie_starter_share_falling",
      "team_top_load_change",
      "team_pp_unit_concentration_change",
    ]);
  });

  it("classifies opportunity signal severity thresholds", () => {
    expect(
      buildOpportunitySignals({
        toiTrend: {
          seasonSeconds: null,
          last20Seconds: 700,
          last10Seconds: null,
          last5Seconds: 735,
          deltaLast5VsLast20Seconds: 35,
        },
        metrics: [],
      })[0]?.severity,
    ).toBe("low");
    expect(
      buildOpportunitySignals({
        toiTrend: {
          seasonSeconds: null,
          last20Seconds: 700,
          last10Seconds: null,
          last5Seconds: 610,
          deltaLast5VsLast20Seconds: -90,
        },
        metrics: [],
      })[0],
    ).toMatchObject({ type: "usage_drop", severity: "medium" });
    expect(
      buildOpportunitySignals({
        toiTrend: {
          seasonSeconds: null,
          last20Seconds: 700,
          last10Seconds: null,
          last5Seconds: 700,
          deltaLast5VsLast20Seconds: 0,
        },
        metrics: [
          {
            metricKey: "sog_per_60",
            label: "SOG/60",
            shortLabel: "SOG/60",
            season: null,
            last20: {
              value: 5,
              formattedValue: "5.00",
              percentile: 60,
              rank: 15,
            },
            last10: null,
            last5: {
              value: 6,
              formattedValue: "6.00",
              percentile: 76,
              rank: 7,
            },
            deltaLast5VsLast20: 16,
            deltaLast5VsSeason: null,
          },
        ],
      })[0],
    ).toMatchObject({ type: "shot_volume_spike", severity: "medium" });
  });
});

it("T28 describes actual overlapping last20 and last5 opportunity values", () => {
  const signals = buildOpportunitySignals({
    toiTrend:{seasonSeconds:950,last20Seconds:920,last10Seconds:960,last5Seconds:1025,deltaLast5VsLast20Seconds:105},
    metrics:[{metricKey:"shot_attempts_per_60",label:"Shot Attempts/60",shortLabel:"Attempts/60",season:null,last20:{value:1,formattedValue:"1",percentile:0,rank:100},last10:null,last5:{value:2,formattedValue:"2",percentile:10,rank:90},deltaLast5VsLast20:10,deltaLast5VsSeason:null}],
    skaterPeerCounts:new Map([["shot_attempts_per_60",{last20:100,last5:100}]]),
  });
  expect(signals[0].evidence).toBe("17:05 in the last 5, 15:20 in up to 20 games.");
  expect(signals[1].evidence).toBe("Attempts/60 percentile: 10% in the last 5, 0% in up to 20 games.");
});

it("uses exact shot-window peer counts for display without changing numerical opportunity results", async () => {
  const cases = [[4,10],[5,9],[10,4],[10,10],[null,10]] as const;
  buildContextualRankingsSurfacesMock.mockImplementation(async (request:ContextualRankingsRequest, metricKeys:string[]) =>
    new Map(metricKeys.map(metricKey => {
      const current=request.window==="last5";
      const rows=cases.map(([basePeers,currentPeers],ix)=>{
        const fixture=row({id:ix+1,name:"Invented "+ix,metric:metricKey as ContextualRankingsRequest["metric"],value:current?4:2,percentile:current?99.6:49.4,toiPerGameSeconds:700});
        fixture.metric.qualifiedPeerCount=metricKey==="shot_attempts_per_60"?((current?currentPeers:basePeers) as number):20;
        fixture.sample.gamesPlayed=current?5:12;
        return fixture;
      });
      return [metricKey,response({request:{...request,metric:metricKey as ContextualRankingsRequest["metric"]},rows})];
    })));
  const result=await buildTrendingSurface(parseTrendingRequest({entity:"skaters",season:"20252026",strength:"5v5",metrics:"points_per_60,shot_attempts_per_60"}));
  const signal=(id:number)=>result.rows.find(r=>r.entity.id===id)!.opportunitySignals.find(s=>s.type==="shot_volume_spike")!;
  for (let ix=0;ix<cases.length;ix++) {
    const entry=result.rows.find(r=>r.entity.id===ix+1)!;
    const shot=entry.metrics.find(m=>m.metricKey==="shot_attempts_per_60")!;
    const primary=entry.metrics.find(m=>m.metricKey==="points_per_60")!;
    expect(shot.last20).toHaveProperty("qualifiedPeerCount",cases[ix][0]);
    expect(shot.last5).toHaveProperty("qualifiedPeerCount",cases[ix][1]);
    expect(primary.last20).toHaveProperty("qualifiedPeerCount",20);
    expect(primary.last5).toHaveProperty("qualifiedPeerCount",20);
  }
  for(let id=1;id<=5;id++) {
    expect(signal(id)).toMatchObject({baselineValue:49.4,currentValue:99.6,delta:50.2});
    expect(result.rows.find(r=>r.entity.id===id)?.trendScore).toBe(50.2);
  }
  expect(signal(1).evidence).toBe("Shot Attempts/60 percentile: 99% in the last 5, N/A in all of the last 12 games. Only 4 peers (last 20).");
  expect(signal(2).evidence).toBe("Shot Attempts/60 percentile: 99% in the last 5, 49% in all of the last 12 games. Only 5 peers (last 20). Only 9 peers (last 5).");
  expect(signal(3).evidence).toBe("Shot Attempts/60 percentile: N/A in the last 5, 49% in all of the last 12 games. Only 4 peers (last 5).");
  expect(signal(4).evidence).toBe("Shot Attempts/60 percentile: 99% in the last 5, 49% in all of the last 12 games.");
  expect(signal(5).evidence).toBe("Shot Attempts/60 percentile: 99% in the last 5, N/A in all of the last 12 games. Peer count unknown.");
  for(let id=1;id<=5;id++) expect(signal(id).evidence).not.toMatch(/50\.2 points|part of this window/);
});


it("T56 displayed non-skater delta agrees with the one-decimal endpoints while exact delta survives",()=>{
  const current=81.04, baseline=50.06;
  const signals=buildOpportunitySignals({toiTrend:{seasonSeconds:null,last20Seconds:null,last10Seconds:null,last5Seconds:null,deltaLast5VsLast20Seconds:null}, metrics:[{metricKey:"shot_attempts_per_60",label:"Shot Attempts/60",shortLabel:"Shot Attempts/60",season:null,last10:null,last5:{value:10,formattedValue:"10.00",percentile:current,rank:1},last20:{value:9,formattedValue:"9.00",percentile:baseline,rank:2},deltaLast5VsLast20:current-baseline,deltaLast5VsSeason:null}]});
  expect(signals[0].evidence).toContain("+30.9 points. 50.1% over");
  expect(signals[0].delta).toBe(current-baseline);
});

it("T56 a peer group of one uses singular and suppresses its percentile",()=>{
  const signals=buildOpportunitySignals({toiTrend:{seasonSeconds:null,last20Seconds:null,last10Seconds:null,last5Seconds:null,deltaLast5VsLast20Seconds:null}, metrics:[{metricKey:"shot_attempts_per_60",label:"Shot Attempts/60",shortLabel:"Shot Attempts/60",season:null,last10:null,last5:{value:10,formattedValue:"10.00",percentile:81,rank:1},last20:{value:9,formattedValue:"9.00",percentile:50,rank:2},deltaLast5VsLast20:31,deltaLast5VsSeason:null}],skaterPeerCounts:new Map([["shot_attempts_per_60",{last20:1,last5:12}]])});
  expect(signals[0].evidence).toContain("N/A in up to 20 games. Only 1 peer (last 20).");
});
