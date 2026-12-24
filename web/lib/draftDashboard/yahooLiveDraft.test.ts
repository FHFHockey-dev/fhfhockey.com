import { describe, expect, it } from "vitest";

import type { ProcessedPlayer } from "hooks/useProcessedProjectionsData";
import {
  draftedPlayersWithoutProjection,
  deriveYahooDraftDashboardConfiguration,
  getFirstMissingYahooPick,
  listedPlayersNamedByUnlinkedPicks,
  normalizeYahooDraftListResponse,
  normalizeYahooDraftStateResponse,
  reconcileYahooDraftState,
  yahooUnsupportedLeagueMessage,
  yahooSettingsRequireScoringConfirmation,
  type YahooDraftState,
  type YahooDraftPick,
} from "./yahooLiveDraft";

function projectionPlayer(
  playerId: number,
  yahooPlayerId: string,
  fullName = "Projection Player",
  fhfhPlayerId?: number,
): ProcessedPlayer {
  return {
    playerId,
    fhfhPlayerId,
    yahooPlayerId,
    fullName,
    displayTeam: "TST",
    displayPosition: "C",
    eligiblePositions: ["C"],
    combinedStats: {},
    fantasyPoints: {
      projected: 100,
      actual: null,
      diffPercentage: null,
      projectedPerGame: null,
      actualPerGame: null,
    },
    yahooAvgPick: null,
    yahooAvgRound: null,
    yahooPctDrafted: null,
    projectedRank: null,
    actualRank: null,
  } as ProcessedPlayer;
}

const state: YahooDraftState = {
  session: { gameKey: "477", id: "session-1", status: "active" },
  teams: [
    {
      yahooTeamKey: "team.2",
      name: "Second Team",
      draftPosition: 2,
    },
    {
      yahooTeamKey: "team.1",
      name: "First Team",
      draftPosition: 1,
      isUserTeam: true,
    },
  ],
  settings: {
    teamCount: 2,
    draftOrder: "snake",
    rosterConfig: { C: 1, G: 1, bench: 1, utility: 0 },
    leagueType: "points",
    scoringCategories: { GOALS: 3 },
  },
  picks: [
    {
      pickNumber: 1,
      roundNumber: 1,
      pickInRound: 1,
      yahooTeamKey: "team.1",
      yahooPlayerKey: "477.p.101",
      yahooPlayerId: "101",
      fhfhPlayerId: "9999",
      displayName: "Mapped Player",
      active: true,
    },
    {
      pickNumber: 3,
      roundNumber: 2,
      pickInRound: 1,
      yahooTeamKey: "team.2",
      yahooPlayerKey: "477.p.303",
      yahooPlayerId: "303",
      fhfhPlayerId: "8479999",
      displayName: "Unresolved Player",
      active: true,
    },
    {
      pickNumber: 2,
      roundNumber: 1,
      yahooTeamKey: "team.2",
      yahooPlayerId: "202",
      displayName: "Removed Pick",
      active: false,
    },
  ],
};

describe("Yahoo live draft normalization", () => {
  it("fails closed and accepts an enveloped league payload", () => {
    expect(normalizeYahooDraftListResponse({ leagues: [] }).enabled).toBe(false);
    expect(
      normalizeYahooDraftListResponse({
        data: {
          enabled: true,
          leagues: [
            {
              externalLeagueId: "league-id",
              leagueName: "Keeper League",
              season: 2026,
              supported: false,
              unsupportedReason: "Salary-cap drafts are not supported.",
              session: {
                id: "session-1",
                status: "active",
                providerStatus: "drafting",
              },
            },
          ],
          ranking: { id: "ranking-id", name: "My Board" },
        },
      }),
    ).toEqual({
      enabled: true,
      leagues: [
        {
          externalLeagueId: "league-id",
          name: "Keeper League",
          teamName: undefined,
          season: "2026",
          draftStatus: undefined,
          yahooLeagueUrl: undefined,
          supported: false,
          unsupportedReason: "Salary-cap drafts are not supported.",
          session: {
            id: "session-1",
            status: "active",
            providerStatus: "drafting",
          },
        },
      ],
      ranking: { id: "ranking-id", name: "My Board" },
    });
  });

  it("normalizes camelCase and database-style pick fields", () => {
    const normalized = normalizeYahooDraftStateResponse({
      data: {
        session: {
          id: "session-1",
          provider_status: "drafting",
          snapshot_version: 4,
        },
        teams: [{ yahoo_team_key: "team.1", teamName: "First Team" }],
        settings: { draftOrder: "straight" },
        picks: [
          {
            pick_number: 1,
            round_number: 1,
            pick_in_round: 1,
            yahoo_team_key: "team.1",
            yahoo_player_key: "477.p.101",
            player_name: "Player One",
            auction_cost: 8,
            is_active: true,
            mapping_status: "mapped",
            revision: 2,
          },
        ],
      },
    });

    expect(normalized?.session.status).toBe("active");
    expect(normalized?.session.snapshotVersion).toBe(4);
    expect(normalized?.picks[0]).toMatchObject({
      pickNumber: 1,
      pickInRound: 1,
      displayName: "Player One",
      cost: 8,
      revision: 2,
    });
  });

  it("turns provider support codes into safe league-selector copy", () => {
    expect(
      yahooUnsupportedLeagueMessage("yahoo_salary_cap_unsupported"),
    ).toContain("Salary-cap");
    expect(
      yahooUnsupportedLeagueMessage("yahoo_draft_type_unsupported"),
    ).toContain("Offline and autopick");
    expect(yahooUnsupportedLeagueMessage("raw_provider_secret_code")).not.toContain(
      "raw_provider_secret_code",
    );
  });
});

describe("Yahoo live draft reconciliation", () => {
  it("uses active pick numbers and returns the first missing pick", () => {
    expect(getFirstMissingYahooPick(state.picks)).toBe(2);
  });

  it("uses canonical FHFH IDs and preserves unresolved placeholders", () => {
    const result = reconcileYahooDraftState(state, [
      projectionPlayer(8470001, "101", "Mapped Player", 9999),
      // This deliberately equals fhfhPlayerId for pick 3. It must not match.
      projectionPlayer(8479999, "999", "Unresolved Player"),
    ]);

    expect(result.currentPick).toBe(2);
    expect(result.draftedPlayers).toEqual([
      expect.objectContaining({
        playerId: "8470001",
        yahooMappingStatus: "mapped",
        pickNumber: 1,
      }),
      expect.objectContaining({
        playerId: "-3",
        yahooMappingStatus: "unresolved",
        yahooDisplayName: "Unresolved Player",
        pickNumber: 3,
      }),
    ]);
    expect(result.unresolved).toEqual([
      expect.objectContaining({
        pickNumber: 3,
        displayName: "Unresolved Player",
      }),
    ]);
    expect(result.expectedNext).toMatchObject({
      pickNumber: 2,
      roundNumber: 1,
      pickInRound: 2,
      yahooTeamKey: "team.2",
      predicted: true,
    });
  });

  it("prefers the canonical FHFH identity over NHL and Yahoo fallbacks", () => {
    const onePickState: YahooDraftState = {
      ...state,
      picks: [
        {
          ...state.picks[0],
          nhlPlayerId: 8470002,
        },
      ],
    };
    const result = reconcileYahooDraftState(onePickState, [
      projectionPlayer(8470001, "999", "Canonical Player", 9999),
      projectionPlayer(8470002, "101", "Fallback Player", 8888),
    ]);
    expect(result.draftedPlayers[0]).toMatchObject({
      playerId: "8470001",
      yahooMappingStatus: "mapped",
    });
  });

  it("refuses an ambiguous exact Yahoo ID instead of guessing", () => {
    const onePickState = { ...state, picks: [state.picks[0]] };
    const result = reconcileYahooDraftState(onePickState, [
      projectionPlayer(1, "101"),
      projectionPlayer(2, "101"),
    ]);
    expect(result.unresolved[0]?.reason).toContain("multiple");
    expect(result.draftedPlayers[0]?.playerId).toBe("-1");
  });

  it("does not derive a player ID from a stale-season Yahoo key", () => {
    const staleKeyState: YahooDraftState = {
      ...state,
      picks: [
        {
          ...state.picks[0],
          yahooPlayerKey: "465.p.101",
          yahooPlayerId: null,
        },
      ],
    };
    const result = reconcileYahooDraftState(staleKeyState, [
      projectionPlayer(8470001, "101"),
    ]);
    expect(result.draftedPlayers[0]?.yahooMappingStatus).toBe("unresolved");
    expect(result.unresolved).toHaveLength(1);
  });

  it("preserves review-required identities as unresolved placeholders", () => {
    const reviewState: YahooDraftState = {
      ...state,
      picks: [
        {
          ...state.picks[0],
          mappingStatus: "review_required",
        },
      ],
    };
    const result = reconcileYahooDraftState(reviewState, [
      projectionPlayer(8470001, "101"),
    ]);
    expect(result.draftedPlayers[0]).toMatchObject({
      playerId: "-1",
      yahooMappingStatus: "review_required",
    });
    expect(result.unresolved[0]?.reason).toContain("requires review");
  });

  describe("a linked player with no projection", () => {
    const linked: YahooDraftPick = { ...state.picks[0], fhfhPlayerId: 9796, nhlPlayerId: 8485388, displayName: "V. Eklund", mappingStatus: "mapped", fhfhName: "Victor Eklund", fhfhPosition: "RW", position: "LW,RW" };
    const drafted = (pick: Partial<YahooDraftPick>, players = [projectionPlayer(8470001, "101")]) =>
      // As the page gets it: through the reader of the server's answer.
      reconcileYahooDraftState(normalizeYahooDraftStateResponse({ ...state, picks: [{ ...linked, yahooPlayerKey: "477.p.33430", yahooPlayerId: "33430", ...pick }] }), players);

    it("keeps the pick under the player's own id, with our name and position", () => {
      const result = drafted({});
      expect(result.draftedPlayers).toEqual([expect.objectContaining({ playerId: "8485388", yahooMappingStatus: "mapped", yahooDisplayName: "Victor Eklund", yahooPosition: "LW,RW" })]);
      expect(result.unresolved).toEqual([]);
    });

    it("is the same player once a source projects them, so they are never on offer", () => {
      expect(drafted({}, [projectionPlayer(8485388, "33430")]).draftedPlayers[0].playerId).toBe("8485388");
    });

    it.each([["no link", { mappingStatus: "unmapped" }], ["a link under review", { mappingStatus: "review_required" }], ["no NHL number", { nhlPlayerId: null }]])("stays unmatched with %s", (_name, pick) => {
      const result = drafted(pick);
      expect(result.draftedPlayers[0].playerId).toBe("-1");
      expect(result.unresolved).toHaveLength(1);
    });

    it("takes Yahoo's position over ours, and ours when Yahoo has none", () => {
      expect(drafted({ position: "D" }).draftedPlayers[0].yahooPosition).toBe("D");
      expect(drafted({ position: null }).draftedPlayers[0].yahooPosition).toBe("RW");
    });

    it("lists drafted players the projections don't have, without inventing numbers", () => {
      const listed = projectionPlayer(8470001, "101");
      const [pick] = drafted({}).draftedPlayers;
      const extra = draftedPlayersWithoutProjection([listed], [pick, { ...pick, playerId: "8470001" }, { ...pick, playerId: "999", yahooDisplayName: undefined }]);
      expect(extra).toHaveLength(1);
      expect(extra[0]).toMatchObject({ playerId: 8485388, fullName: "Victor Eklund", displayPosition: "LW,RW", combinedStats: {}, fantasyPoints: { projected: null, actual: null } });
    });
  });

  describe("a listed player an unlinked pick names", () => {
    const pick = { playerId: "-3", source: "yahoo", yahooPlayerId: "33913", yahooDisplayName: "Ivar Stenberg", yahooPosition: "LW" };
    const listed = (playerId: number, fullName: string, displayPosition: string | null, yahooPlayerId?: string): ProcessedPlayer =>
      ({ ...projectionPlayer(playerId, "", fullName), displayPosition, eligiblePositions: undefined, yahooPlayerId });
    const held = (players: ProcessedPlayer[], ...picks: Array<Partial<typeof pick>>) =>
      [...listedPlayersNamedByUnlinkedPicks(players, (picks.length ? picks : [{}]).map((change) => ({ ...pick, ...change })))];

    it.each(["LW", "L", "F", "C/LW", "RW"])("is taken when the name and position (%s) fit one player", (position) => {
      expect(held([listed(1, "Ivar Sténberg", position), listed(2, "Otto Stenberg", "LW")])).toEqual(["1"]);
    });

    it.each<[string, ProcessedPlayer[]]>([
      ["two players fit", [listed(1, "Ivar Stenberg", "LW"), listed(2, "Ivar Stenberg", "C")]],
      ["the position is another one", [listed(1, "Ivar Stenberg", "D")]],
      ["the position isn't known", [listed(1, "Ivar Stenberg", null)]],
      ["that player belongs to another Yahoo player", [listed(1, "Ivar Stenberg", "LW", "477.p.7")]],
    ])("is left alone when %s", (_name, players) => { expect(held(players)).toEqual([]); });

    it("is left alone when two picks name the same player, or a pick has only a number", () => {
      const players = [listed(1, "Ivar Stenberg", "LW")];
      expect(held(players, {}, { playerId: "-9", yahooPlayerId: "8" })).toEqual([]);
      expect(held(players, { yahooDisplayName: "477.p.33913" })).toEqual([]);
    });

    it("tells two players of one name apart by position", () => {
      const players = [listed(1, "Elias Pettersson", "C"), listed(2, "Elias Pettersson", "D")];
      expect(held(players, { yahooDisplayName: "Elias Pettersson", yahooPosition: "D" })).toEqual(["2"]);
    });

    it("needs nothing for a pick that already has its player", () => {
      expect(held([listed(1, "Ivar Stenberg", "LW")], { playerId: "1" })).toEqual([]);
    });
  });

  it("retains validated playoff week IDs from the server", () => {
    expect(deriveYahooDraftDashboardConfiguration({ ...state, settings: { ...state.settings, playoffWeeks: [26, 24, 25] } }).playoffWeeks).toEqual([24, 25, 26]);
    expect(deriveYahooDraftDashboardConfiguration({ ...state, settings: { ...state.settings, playoffWeeks: [] } }).playoffWeeks).toEqual([]);
    expect(deriveYahooDraftDashboardConfiguration({ ...state, settings: { ...state.settings, playoffWeeks: [0, 999] } }).playoffWeeks).toBeUndefined();
  });

  it("separates Yahoo points by player type and retains fractional and negative scoring", () => {
    const configuration = deriveYahooDraftDashboardConfiguration({ ...state, settings: {
      ...state.settings,
      scoringCategories: {
        HITS: 0.5, GOALS: 6, ASSISTS: 4, PP_POINTS: 1.5, SH_POINTS: 3,
        PLUS_MINUS: 1, BLOCKED_SHOTS: 1.2, SHOTS_ON_GOAL: 0.9,
        WINS_GOALIE: 5, SAVES_GOALIE: 0.6, SHUTOUTS_GOALIE: 5, GOALS_AGAINST_GOALIE: -2.5,
        PENALTY_MINUTES: -0.5, FACEOFFS_WON: 0, INVALID: "invalid",
      },
    } });
    expect(configuration.scoringCategories).toEqual({
      HITS: 0.5, GOALS: 6, ASSISTS: 4, PP_POINTS: 1.5, SH_POINTS: 3,
      PLUS_MINUS: 1, BLOCKED_SHOTS: 1.2, SHOTS_ON_GOAL: 0.9,
      PENALTY_MINUTES: -0.5, FACEOFFS_WON: 0,
    });
    expect(configuration.goalieScoringCategories).toEqual({
      WINS_GOALIE: 5, SAVES_GOALIE: 0.6, SHUTOUTS_GOALIE: 5, GOALS_AGAINST_GOALIE: -2.5,
    });
  });

  it("clears an absent scoring group without supplying defaults, and retains category league weights", () => {
    expect(deriveYahooDraftDashboardConfiguration(state).goalieScoringCategories).toEqual({});
    expect(deriveYahooDraftDashboardConfiguration({ ...state, settings: {
      ...state.settings, scoringCategories: { SAVE_PERCENTAGE: 2, GOALS_AGAINST_AVERAGE: -3 },
    } })).toMatchObject({ scoringCategories: {}, goalieScoringCategories: { SAVE_PERCENTAGE: 2, GOALS_AGAINST_AVERAGE: -3 } });
    const categories = deriveYahooDraftDashboardConfiguration({ ...state, settings: {
      ...state.settings, leagueType: "categories", scoringCategories: {},
      categoryWeights: { GOALS: 1, WINS_GOALIE: 1, SAVE_PERCENTAGE: 1 },
    } });
    expect(categories.categoryWeights).toEqual({ GOALS: 1, WINS_GOALIE: 1, SAVE_PERCENTAGE: 1 });
    expect(categories.scoringCategories).toBeUndefined();
    expect(categories.goalieScoringCategories).toBeUndefined();
  });

  it("preserves this league's local order when Yahoo omits positions, including resume and apply", () => {
    const missing = { ...state, teams: state.teams.map((team) => ({ ...team, draftPosition: undefined })),
      settings: { ...state.settings, isSnakeDraft: true, diagnostics: { inferredDraftOrder: true } }, picks: [] };
    const local = { draftOrder: ["team.2", "team.1"], draftOrderMode: "standard" as const, reversedRounds: [] };
    const configuration = deriveYahooDraftDashboardConfiguration(missing, local);
    expect(configuration.draftOrder).toEqual(local.draftOrder);
    expect(configuration.draftOrderMode).toBe("standard");
    expect(reconcileYahooDraftState(missing, [], local).expectedNext.yahooTeamKey).toBe("team.2");
    expect(deriveYahooDraftDashboardConfiguration(missing, configuration).draftOrder).toEqual(local.draftOrder);
    expect(missing.teams.every((team) => team.draftPosition === undefined)).toBe(true);
    const stopped = { ...missing, session: { ...missing.session, status: "stopped" as const } };
    const resumed = { ...missing, session: { ...missing.session, status: "predraft" as const } };
    expect(deriveYahooDraftDashboardConfiguration(stopped, local).draftOrder).toEqual(local.draftOrder);
    expect(deriveYahooDraftDashboardConfiguration(resumed, local).draftOrderMode).toBe("standard");
  });

  it("never uses another league's order and prefers complete provider positions", () => {
    const local = { draftOrder: ["team.2", "team.1"], draftOrderMode: "snake" as const };
    expect(deriveYahooDraftDashboardConfiguration(state, local).draftOrder).toEqual(["team.1", "team.2"]);
    const missing = { ...state, teams: state.teams.map((team) => ({ ...team, draftPosition: undefined })) };
    for (const draftOrder of [["other.1", "other.2"], ["team.1", "team.1"], ["team.1"]]) {
      expect(deriveYahooDraftDashboardConfiguration(missing, { draftOrder }).draftOrder).toEqual(["team.1", "team.2"]);
    }
  });

  it("uses local custom reversed rounds for predictions without changing actual pick ownership", () => {
    const missing = { ...state, teams: state.teams.map((team) => ({ ...team, draftPosition: undefined })),
      settings: { ...state.settings, isSnakeDraft: true, diagnostics: { inferredDraftOrder: true } },
      picks: [1, 2].map((pickNumber) => ({ ...state.picks[0], pickNumber })) };
    const local = { draftOrder: ["team.2", "team.1"], draftOrderMode: "custom" as const, reversedRounds: [2] };
    const result = reconcileYahooDraftState(missing, [], local);
    expect(result.expectedNext).toMatchObject({ roundNumber: 2, yahooTeamKey: "team.1" });
    expect(result.draftedPlayers.every((pick) => pick.teamId === state.picks[0].yahooTeamKey)).toBe(true);
    expect(deriveYahooDraftDashboardConfiguration(missing, local).reversedRounds).toEqual([2]);
  });

  it("derives a sorted Yahoo team configuration without provider keys leaking", () => {
    expect(deriveYahooDraftDashboardConfiguration(state)).toMatchObject({
      teamCount: 2,
      draftOrder: ["team.1", "team.2"],
      customTeamNames: {
        "team.1": "First Team",
        "team.2": "Second Team",
      },
      myTeamId: "team.1",
      isSnakeDraft: true,
      rosterConfig: { C: 1, G: 1, bench: 1, utility: 0 },
    });
  });

  it("requires confirmation for partially normalized scoring diagnostics", () => {
    expect(
      yahooSettingsRequireScoringConfirmation({
        ...state,
        settings: {
          ...state.settings,
          scoringCategories: { GOALS: 3 },
          requiresScoringConfirmation: true,
          unsupportedScoringStats: ["CUSTOM_STAT"],
        },
      }),
    ).toBe(true);
  });

  it("warns when snake order was inferred despite a normalized boolean", () => {
    const inferredState = {
      ...state,
      settings: {
        ...state.settings,
        isSnakeDraft: true,
        diagnostics: { inferredDraftOrder: true },
      },
    };
    expect(reconcileYahooDraftState(inferredState, []).warnings).toHaveLength(1);
  });

  it("does not warn about inferred order before a Yahoo draft state exists", () => {
    expect(reconcileYahooDraftState(null, []).warnings).toEqual([]);
  });
});
