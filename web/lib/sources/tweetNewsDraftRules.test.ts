import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTeamDirectory } from "./lineupSourceIngestion";
import { buildLinesCccSourceFromIftttEvent } from "./linesCccIngestion";
import { buildTweetNewsAmbiguousCandidate, buildTweetNewsAutomationCandidate } from "./tweetNewsAutomation";

// Invented posts in the shapes the Nov 5-6 and Dec 10-11 posts use, read by the real intake parser.
const AT = "2026-11-06T15:00:00.000Z";
const names: Array<[string, string]> = [["Kyle Connor", "L"], ["Mark Scheifele", "C"], ["Gabriel Vilardi", "R"], ["Cole Perfetti", "L"], ["Adam Lowry", "C"],
  ["Alex Iafallo", "L"], ["Morgan Barron", "C"], ["Nino Niederreiter", "R"], ["Vladislav Namestnikov", "C"], ["Josh Morrissey", "D"], ["Dylan DeMelo", "D"],
  ["Dylan Samberg", "D"], ["Neal Pionk", "D"], ["Connor Hellebuyck", "G"], ["Eric Comrie", "G"]];
const people = names.map(([fullName, position], index) => ({ playerId: 100 + index, fullName, lastName: fullName.split(" ").at(-1)!, position, teamId: 52, aliases: [], onOfficialRoster: true }));
const teams = buildTeamDirectory([{ id: 52, name: "Winnipeg Jets", abbreviation: "WPG", logo: "" }, { id: 21, name: "Colorado Avalanche", abbreviation: "COL", logo: "" }] as any);

function read(text: string, handle = "GameDayLines", change: (row: any) => void = () => {}) {
  const roster = new Map([[52, people], [21, []]]) as any;
  const source = buildLinesCccSourceFromIftttEvent({ event: { id: "e", source: "ifttt", source_account: handle, username: handle, text, link_to_tweet: `https://x.com/${handle}/status/2118751085267460402`,
    tweet_id: "2118751085267460402", tweet_created_at: AT, created_at_label: null, raw_payload: {}, received_at: AT } as any,
    snapshotDate: "2026-11-06", teams, rosterByTeam: roster, inferenceRosterByTeam: roster, inferencePublishedAt: AT });
  const meta = source.metadata as any;
  const row: any = { id: "r", source_account: handle, source_label: null, source_handle: handle, author_name: null, source_created_at: AT, tweet_id: "2118751085267460402", tweet_url: null, source_url: null, quoted_tweet_url: null,
    team_id: source.team?.id ?? null, team_abbreviation: source.team?.abbreviation ?? null, parser_classification: source.classification, parser_filter_status: source.nhlFilterStatus, parser_filter_reason: null,
    review_text: text, raw_text: text, enriched_text: text, quoted_text: null, review_status: "pending", reviewed_category: null, reviewed_subcategory: null, selected_highlights: [], review_assignments: [], notes: null,
    metadata: { retainedInterpretation: meta?.interpretation, intakeRosterEvidence: meta?.intakeRosterEvidence } };
  change(row);
  const players = people.map((player) => ({ id: player.playerId, fullName: player.fullName, lastName: player.lastName, aliases: [], position: player.position, team_id: 52 }));
  return { auto: buildTweetNewsAutomationCandidate({ row, players, nowIso: AT }), draft: buildTweetNewsAmbiguousCandidate({ row, players, nowIso: AT }) };
}
const rule = (text: string, handle?: string, change?: (row: any) => void) => (read(text, handle, change).draft?.metadata.automation as any)?.draftRuleId;

const TRIOS = "Connor - Scheifele - Vilardi\nPerfetti - Lowry - Iafallo\nBarron - Namestnikov - Niederreiter";
const PAIRS = "Morrissey - DeMelo\nSamberg - Pionk";
const LINEUP = `#GoJetsGo Lineup vs. COL\n\n${TRIOS}\n\n${PAIRS}`;

describe("draft rules for posts the phrase rules cannot place (TJ #369)", () => {
  beforeEach(() => { vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true"); vi.stubEnv("TWEET_PIPELINE_PUBLISHING_ENABLED", "true"); });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["listed-lineup", LINEUP, "DFOFantasy", "LINE COMBINATION", "FORWARD LINES", 13],
    ["single-starter", "🥅: Eric Comrie (WPG) ✅ will start Friday @ COL.", "DFOFantasy", "GOALIE START", "EXPECTED STARTER", 1],
    ["single-starter", "RT @someone: Eric Comrie starting tonight for the #NHLJets", "GameDayGoalies", "GOALIE START", "EXPECTED STARTER", 1],
    ["dfo-player-heading", "Cole Perfetti: Injury: Perfetti (hip) will travel with Winnipeg on their road trip.", "DFOFantasy", "INJURY", "INJURY UPDATE", 1],
    ["dfo-player-heading", "Cole Perfetti: Line Change: Perfetti is expected to move up for Winnipeg on Friday.", "DFOFantasy", "LINE CHANGE", "PROJECTED ROLE", 1],
    ["roster-account-move", "Winnipeg has assigned Elias Someone to Manitoba. #NHLJets", "NHL_Rosters", "TRANSACTION", "ROSTER MOVE", 1],
  ])("%s names the draft and never publishes it", (ruleId, text, handle, category, subcategory, players) => {
    const { auto, draft } = read(text, handle);
    expect(auto).toBeNull();
    expect(draft).toMatchObject({ category, subcategory, cardStatus: "draft", publishedAt: null });
    expect(draft!.playerAssignments).toHaveLength(players);
    expect(draft!.metadata.automation).toMatchObject({ draftRuleId: ruleId, dictionaryGap: false, autoPublish: false });
  });

  it("keeps a player it cannot identify by name only", () => {
    expect(read("Winnipeg has recalled Elias Someone from Manitoba. #NHLJets", "NHL_Rosters").draft?.playerAssignments ?? [])
      .toEqual([{ playerId: null, playerName: "Elias Someone", teamId: 52 }]);
  });

  it.each([
    ["shifts seen during a game", `First three #NHLJets shifts of the third period:\n${TRIOS}`],
    ["a lineup cut before its pairs", `#GoJetsGo Lineup vs. COL\n\n${TRIOS}`],
    ["a player listed twice", LINEUP.replace("Samberg - Pionk", "Samberg - DeMelo")],
    ["a goalie change during a game", "Eric Comrie has the net for the #NHLJets to start the second period."],
    ["a guess about the starter", "Eric Comrie could start tonight for the #NHLJets"],
    ["a start among other news", "Eric Comrie starting tonight for the #NHLJets. Cole Perfetti stays home"],
    ["the DFO layout from another account", "Cole Perfetti: Injury: Perfetti (hip) will travel with Winnipeg."],
    ["the roster layout as a repost", "RT @someone: Winnipeg has assigned Elias Someone to Manitoba. #NHLJets"],
  ])("leaves %s to a person", (_name, text) => {
    expect(rule(text, _name.includes("repost") ? "NHL_Rosters" : "GameDayNewsNHL")).toBeUndefined();
  });

  it("needs an accepted club", () => {
    expect(rule(LINEUP, "DFOFantasy")).toBe("listed-lineup");
    expect(rule(LINEUP, "DFOFantasy", (row) => { row.parser_filter_status = "rejected_ambiguous"; })).toBeUndefined();
    expect(rule(LINEUP, "DFOFantasy", (row) => { row.team_id = null; })).toBeUndefined();
  });
});
