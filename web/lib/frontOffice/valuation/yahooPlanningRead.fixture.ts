import type { YahooPlanningRead } from "./yahooPlanningRead";

// Serialized loadYahooPlanningSnapshot result after four automatic reads of synthetic resources.
// The cache returned different settings, availability and roster times. No Front Office additions.
export const yahooPlanningFixture = {
  snapshot: {
    id: "yahoo:team-a:2026-12-12T12:00:00.000Z",
    context: {
      provider: "yahoo", seasonId: 20262027, leagueId: "league-a", teamId: "team-a", startDate: "2026-12-14",
      endDate: "2026-12-15", timeZone: "America/New_York", asOf: "2026-12-12T12:00:00.000Z",
    },
    players: [
      {
        id: "11", name: "Wing", teamAbbreviation: "NYR", eligiblePositions: ["LW"], playerClass: "skater",
        nhlId: 9000011, eligibilityVerified: true, availability: "rostered", ownership: null, canDrop: true,
        holdValue: null, reserveEligibility: [], providerId: "453.p.111", injury: null,
      },
      {
        id: "12", name: "Flex", teamAbbreviation: "BOS", eligiblePositions: ["LW", "D"], playerClass: "skater",
        nhlId: 9000012, eligibilityVerified: true, availability: "rostered", ownership: null, canDrop: true,
        holdValue: null, reserveEligibility: [], providerId: "453.p.112", injury: null,
      },
      {
        id: "13", name: "Anchor", teamAbbreviation: "DAL", eligiblePositions: ["D"], playerClass: "skater",
        nhlId: 9000013, eligibilityVerified: true, availability: "rostered", ownership: null, canDrop: true,
        holdValue: null, reserveEligibility: [], providerId: "453.p.113", injury: null,
      },
      {
        id: "21", name: "Defender", teamAbbreviation: "BOS", eligiblePositions: ["D"], playerClass: "skater",
        nhlId: 9000021, eligibilityVerified: false, availability: "rostered", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [],
      },
      {
        id: "22", name: "Peer Flex", teamAbbreviation: "BOS", eligiblePositions: ["LW"], playerClass: "skater",
        nhlId: 9000022, eligibilityVerified: false, availability: "rostered", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [],
      },
      {
        id: "31", name: "Wire D", teamAbbreviation: "BOS", eligiblePositions: ["D"], playerClass: "skater",
        nhlId: 9000031, eligibilityVerified: true, availability: "free_agent", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [], injury: null, waiverClearsAt: null, providerId: "453.p.131",
      },
      {
        id: "32", name: "Wire LW", teamAbbreviation: "NYR", eligiblePositions: ["LW"], playerClass: "skater",
        nhlId: 9000032, eligibilityVerified: true, availability: "free_agent", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [], injury: null, waiverClearsAt: null, providerId: "453.p.132",
      },
      {
        id: "33", name: "Wire C", teamAbbreviation: "BOS", eligiblePositions: ["C"], playerClass: "skater",
        nhlId: 9000033, eligibilityVerified: true, availability: "free_agent", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [], injury: null, waiverClearsAt: null, providerId: "453.p.133",
      },
      {
        id: "34", name: "Pending claim", teamAbbreviation: "BOS", eligiblePositions: ["D"],
        playerClass: "skater", nhlId: 9000034, eligibilityVerified: true, availability: "waivers",
        ownership: null, canDrop: null, holdValue: null, reserveEligibility: [], injury: null,
        waiverClearsAt: null, providerId: "453.p.134",
      },
      {
        id: "41", name: "Unseen", teamAbbreviation: "NYR", eligiblePositions: ["LW"], playerClass: "skater",
        nhlId: 9000041, eligibilityVerified: false, availability: "unknown", ownership: null, canDrop: null,
        holdValue: null, reserveEligibility: [],
      },
    ],
    games: [
      {
        id: "2026020500", date: "2026-12-14", startsAt: "2026-12-14T23:00:00Z", teamAbbreviation: "BOS",
        opponent: "NYR", home: true, status: "scheduled",
      },
      {
        id: "2026020500", date: "2026-12-14", startsAt: "2026-12-14T23:00:00Z", teamAbbreviation: "NYR",
        opponent: "BOS", home: false, status: "scheduled",
      },
      {
        id: "2026020501", date: "2026-12-15", startsAt: "2026-12-15T23:00:00Z", teamAbbreviation: "BOS",
        opponent: "DAL", home: true, status: "scheduled",
      },
      {
        id: "2026020501", date: "2026-12-15", startsAt: "2026-12-15T23:00:00Z", teamAbbreviation: "DAL",
        opponent: "BOS", home: false, status: "scheduled",
      },
    ],
    forecasts: [], matchupWeeks: [{ gameKey: "453", week: 10, startDate: "2026-12-14", endDate: "2026-12-15" }],
    evidence: {
      schedule: {
        source: "roster_optimizer_team_games", asOf: "2026-12-12T11:28:00.000Z", seasonId: 20262027,
        completeness: "complete", limitations: [],
      },
      identities: {
        source: "fhfh_player_identities + current-season rosters", asOf: "2026-12-12T11:27:00.000Z",
        seasonId: 20262027, completeness: "complete", limitations: [],
      },
      yahooLeagueRules: {
        source: "Yahoo league settings and owned team metadata", asOf: "2026-12-12T11:30:00.000Z",
        seasonId: 20262027, completeness: "complete",
        limitations: [
          "waiver mode (uses_faab): reported \"0\", verified",
          "FAAB budget remaining (faab_balance): not reported",
          "waiver period (days) (waiver_time): not reported",
          "waiver type (waiver_type): not reported",
          "waiver rule (waiver_rule): not reported",
          "lineup change deadline (weekly_deadline): reported \"intraday\", verified",
          "goalie minimum (games) (min_games_played): reported \"0\", verified",
        ],
      },
      acquisitionTiming: {
        source: "Inferred from Yahoo weekly deadline", asOf: "2026-12-12T11:30:00.000Z", seasonId: 20262027,
        completeness: "partial",
        limitations: [
          "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.",
        ],
      },
      roster: {
        source: "Yahoo authorized current roster", asOf: "2026-12-12T11:59:00.000Z", seasonId: 20262027,
        completeness: "complete",
        limitations: [
          "League settings were read from Yahoo at 2026-12-12T11:30:00.000Z and are reused for up to 6 hours; Refresh provider reads them again.",
          "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.",
          "Yahoo does not report these league rules; confirm them in League rules: whether the add timing inferred from Yahoo's weekly deadline is right; the exact weekly add reset time (league-local midnight is assumed).",
          "League availability was scanned at 2026-12-12T11:50:00.000Z; it rescans every 15 minutes, when league rosters change, or on Refresh provider.",
        ],
      },
      availability: {
        source: "Yahoo league ownership (1 pages)", asOf: "2026-12-12T11:50:00.000Z", seasonId: 20262027,
        completeness: "complete", limitations: [],
      },
    },
    roster: [
      { playerId: "11", position: "active" },
      { playerId: "12", position: "active" },
      { playerId: "13", position: "bench" },
    ],
    rules: {
      lineupMode: "daily", rosterSlots: { LW: 1, D: 1, bench: 1, utility: 0 }, acquisitionTiming: "same_day",
      acquisitionCost: 1,
      periods: [
        {
          id: "yahoo-week-10", start: "2026-12-14T05:00:00.000Z", end: "2026-12-16T05:00:00.000Z", remaining: 3,
          source: "provider", timeZone: "America/New_York",
        },
      ],
      scoring: { mode: "points", weights: { GOALS: 3, BLOCKED_SHOTS: 1 }, categories: [] },
      goalieMinimum: {
        required: 0, credited: null, counts: "unknown", penalty: "unknown", periodStart: "2026-12-14",
        periodEnd: "2026-12-16",
      },
      unsupported: [], waivers: { mode: "priority", remainingBudget: null },
    },
    lockedAssignments: [], pastLineups: [], realized: {},
    opponent: {
      roster: [{ playerId: "21", position: "active" }, { playerId: "22", position: "active" }], realized: {},
      remaining: null,
    },
    acquisitionEvidence: {
      source: "Yahoo team roster_adds and league current_week", fetchedAt: "2026-12-12T12:00:00.000Z",
      asOf: "2026-12-12T12:00:00.000Z",
      counter: { present: true, coverageType: "week", coverageWeek: 10, reportedValue: "1", used: 1 },
      limit: { present: true, reportedValue: "4", verified: true },
      period: { week: 10, startDate: "2026-12-14", endDate: "2026-12-15", containsHorizon: true }, remaining: 3,
      limitations: [],
    },
  },
  capabilities: {
    roster: true, availability: true, rules: false, matchup: true, acquisitions: true,
    limitations: [
      "League settings were read from Yahoo at 2026-12-12T11:30:00.000Z and are reused for up to 6 hours; Refresh provider reads them again.",
      "Add timing is inferred from Yahoo's weekly deadline (same-day); change it in League rules if your league differs.",
      "Yahoo does not report these league rules; confirm them in League rules: whether the add timing inferred from Yahoo's weekly deadline is right; the exact weekly add reset time (league-local midnight is assumed).",
      "League availability was scanned at 2026-12-12T11:50:00.000Z; it rescans every 15 minutes, when league rosters change, or on Refresh provider.",
    ],
    diagnostics: [
      "Yahoo reads this snapshot: 4 (RSO_YAHOO_DIET on; availability scan reused).",
      "Yahoo availability read: 1 pages attempted, 1 returned, 1 accepted; 4 accepted rows, 4 unique, 0 repeats. 0 ms elapsed; 8000 ms budget checked between page batches. Stopped: end of list.",
      "Yahoo availability matches: 4 unique catalog matches, 0 unmatched; 0 rostered/excluded, 4 candidate matches.",
      "Yahoo provider catalog before search: 5 candidates; 4 both known, 0 eligibility only, 0 availability only, 1 neither known. Eligibility means usable verified positions; availability means free agent or waivers. Discovery complete; unseen players remain unknown.",
    ],
  },
  yahooDiet: true,
} satisfies YahooPlanningRead;
