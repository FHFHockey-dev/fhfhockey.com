// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";

const readings: unknown[][] = [];
vi.mock("./tweetInterpretation", async (load) => {
  const actual = await load<typeof import("./tweetInterpretation")>();
  return { ...actual, interpretTweetUnits: (...args: Parameters<typeof actual.interpretTweetUnits>) => {
    readings.push(args);
    return actual.interpretTweetUnits(...args);
  } };
});

import { buildTeamDirectory } from "./lineupSourceIngestion";
import { buildLinesCccSourceFromIftttEvent } from "./linesCccIngestion";

afterEach(() => vi.unstubAllEnvs());

it("reads a shared-surname lineup for slot settlement with the same inputs as ordinary intake", () => {
  vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
  const teams = buildTeamDirectory([{ id: 6, abbreviation: "BOS", name: "Boston Bruins", logo: "" }]);
  const names: Array<[number, string, string]> = [[8482175, "JJ Peterka", "R"], [8478401, "Pavel Zacha", "C"], [8477956, "David Pastrnak", "R"],
    [8479999, "Casey Mittelstadt", "C"], [8477496, "Elias Lindholm", "C"], [8482177, "Marat Khusnutdinov", "C"],
    [8476854, "Hampus Lindholm", "D"], [8479325, "Charlie McAvoy", "D"], [8477507, "Nikita Zadorov", "D"], [8478840, "Will Borgen", "D"]];
  const bruins = names.map(([playerId, fullName, position]) => ({ playerId, fullName, lastName: fullName.split(" ").at(-1)!, position, teamId: 6 }));
  const at = "2026-11-08T17:34:55.000Z";
  const text = "#NHLBruins Lines:\n\nPeterka - Zacha - Pastrnak\nMittelstadt - Lindholm - Khusnutdinov\n\nLindholm - McAvoy\nZadorov - Borgen";
  const roster = new Map([[6, bruins]]);
  readings.length = 0;
  const source = buildLinesCccSourceFromIftttEvent({ teams, rosterByTeam: roster, inferenceRosterByTeam: roster, inferencePublishedAt: at, snapshotDate: "2026-11-08",
    event: { id: "parity", source: "ifttt", username: "rustymac26", source_account: "rustymac26", text, tweet_created_at: at, received_at: at,
      created_at_label: null, raw_payload: {}, tweet_id: null, link_to_tweet: null } });
  expect(source.team?.id).toBe(6);
  const ofThisPost = readings.filter(args => args[0] === text);
  // Ordinary intake reads the post once with all seven inputs. The settlement trial must do the same,
  // so a shared-surname lineup produces at least two such readings.
  const full = ofThisPost.filter(args => args.length === 7);
  expect(full.length).toBeGreaterThanOrEqual(2);
  for (const args of full) {
    expect(args[3]).toBe(full[0]![3]);
    expect(args[2] === undefined).toBe(full[0]![2] === undefined);
    expect(args[4] === undefined).toBe(full[0]![4] === undefined);
    expect(args[5] === undefined).toBe(full[0]![5] === undefined);
  }
});
