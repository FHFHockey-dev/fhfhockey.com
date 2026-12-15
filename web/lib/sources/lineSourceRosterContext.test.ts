// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { lineTestDatabase } from "lib/lines/testDatabase";
import { createLineSourceRosterContext } from "./lineSourceRosterContext";
import { buildLinesCccSourceFromIftttEvent, toLinesCccRow, type LinesCccIftttEventInput } from "./linesCccIngestion";
import { collectUnresolvedNamesFromLineRows } from "./lineSourceProcessing";
import { fixtureIdentityPlayers, fixtureStatusId, JACK_HUGHES_ID, LUKE_HUGHES_ID, membershipStart } from "./fixtures/groupedAliasIdentityFixture";
import { buildTeamDirectory, type TeamDirectoryEntry } from "./lineupSourceIngestion";
import type { TweetInterpretation } from "./tweetInterpretation";
import { tweetPublicationFromUrl } from "./tweetPublicationTime";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const teams = [
  { id: 4, abbreviation: "PHI", name: "Philadelphia Flyers", logo: "", slug: "philadelphia-flyers", hashtags: [], location: "Philadelphia", shortName: "Flyers" },
  { id: 21, abbreviation: "COL", name: "Colorado Avalanche", logo: "", slug: "colorado-avalanche", hashtags: [], location: "Colorado", shortName: "Avalanche" },
] satisfies TeamDirectoryEntry[];
const seasonId = 20262027;
const trade = "2026-11-18T17:00:00.000001Z";
const before = "2026-11-18T17:00:00.000000Z";
const players = { fullName: "Jean-Luc Foudy", lastName: "Foudy", position: "C" };
const roster = (teamId: number, playerId: number, created_at: string, ended_at: string | null = null) =>
  ({ teamId, playerId, seasonId, players, created_at, ended_at, is_current: !ended_at });
const event = (when: string | null, author = "amandacstein"): LinesCccIftttEventInput => ({
  id: "queue-1", source: "ifttt", source_account: author, username: author, text: "JLF is skating.",
  link_to_tweet: "https://x.com/amandacstein/status/12345", tweet_id: "12345", tweet_created_at: when, created_at_label: null,
  received_at: "2026-11-19T15:00:00Z", raw_payload: {},
});

afterEach(() => vi.unstubAllEnvs());

describe("line source publication-time context", () => {
  it("reuses a guarded exact spelling on a distinct later original in its printed scope", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "true");
    const clubs = buildTeamDirectory([
      { id: 1, name: "New Jersey Devils", abbreviation: "NJD", logo: "" },
      { id: 8, name: "Montréal Canadiens", abbreviation: "MTL", logo: "" },
    ]);
    const early = "2026-12-04T14:00:00.100Z";
    const activated = "2026-12-04T14:10:00.100Z";
    const later = "2026-12-04T14:20:00.100Z";
    const retired = "2026-12-04T14:30:00.100Z";
    const afterRetirement = "2026-12-04T14:40:00.100Z";
    const carried = "New Jersey Devils lines:\n\nForwards:\nBratt - JHughes - Meier";
    const njd = fixtureIdentityPlayers.filter(player => player.club === 1).map(player => ({
      ...roster(1, player.id, membershipStart), players: player,
    }));
    const legacy = { source: "manual", alias: "J. Hughes", position_group: "F", player_id: JACK_HUGHES_ID,
      team_id: 1, created_at: membershipStart, updated_at: membershipStart };
    async function parse(text: string, publishedAt: string, sequence: number,
      state: "unsaved" | "saved" | "traded" | "namesake" | "retired",
      originalStatusTime = publishedAt,
      positionGroup: "F" | null = "F",
    ) {
      const saved = { ...legacy, source: "grouped_review", alias: "JHughes", position_group: positionGroup,
        created_at: activated, updated_at: activated };
      const members = state === "traded" ? njd.map(player => player.playerId === JACK_HUGHES_ID ? { ...player, teamId: 8 } : player)
        : state === "namesake" ? [...njd, { ...roster(1, 9481559, membershipStart),
          players: { id: 9481559, fullName: "James Hughes", lastName: "Hughes", position: "C", club: 1 } }] : njd;
      const stored = state === "retired" ? { ...saved, source: "grouped_review_retired", updated_at: retired } : saved;
      const db = lineTestDatabase({ rosters: members, lineup_player_name_aliases: state === "unsaved" ? [legacy] : [legacy, stored] });
      const rpc = vi.fn((_name: string, args: { p_at: string }) => Promise.resolve({
        data: state !== "unsaved" && Date.parse(args.p_at) >= Date.parse(activated)
          && (state !== "retired" || Date.parse(args.p_at) < Date.parse(retired)) ? [saved] : [], error: null,
      }));
      const loader = createLineSourceRosterContext({ rpc, from(table: string) {
        const q = db.from(table);
        if (table === "lineup_player_name_aliases") q.or = () => q;
        return q;
      } }, clubs, "2026-12-04");
      const id = fixtureStatusId(originalStatusTime, sequence);
      const raw = { ...event(publishedAt, "fixture18"), text, tweet_id: id, link_to_tweet: "https://x.com/fixture18/status/" + id,
        received_at: "2026-12-04T15:00:00Z" };
      const context = await loader.forReport(raw);
      const source = buildLinesCccSourceFromIftttEvent({ event: raw, teams: clubs, snapshotDate: "2026-12-04", ...context });
      const row = toLinesCccRow({ source, rosterEntries: context.rosterByTeam.get(source.team?.id ?? 0) });
      return { id, row, rpc, source, reviews: collectUnresolvedNamesFromLineRows([row]) };
    }
    const asOf = await parse(carried, early, 31, "unsaved");
    const historicalRead = await parse(carried, early, 31, "saved");
    expect(historicalRead.source.metadata?.interpretation).toEqual(asOf.source.metadata?.interpretation);
    expect(historicalRead.row.line_1_player_ids).toBeNull();
    expect(historicalRead.source.matchedPlayerIds).not.toContain(JACK_HUGHES_ID);

    const beforeSave = await parse(carried, later, 32, "unsaved");
    expect(beforeSave.row.line_1_player_ids).toBeNull();
    const accepted = await parse(carried, later, 33, "saved");
    expect(accepted.id).not.toBe(beforeSave.id);
    expect(accepted.row.line_1_player_ids).toContain(JACK_HUGHES_ID);
    expect(accepted.reviews).toHaveLength(0);
    expect(accepted.rpc).toHaveBeenCalledOnce();
    expect(accepted.rpc).toHaveBeenCalledWith("alias_review_rules_at",
      expect.objectContaining({ p_at: later, p_teams: [1, 8], p_offset: 0 }));
    expect((await parse(carried, later, 38, "retired")).row.line_1_player_ids).toContain(JACK_HUGHES_ID);
    const after = await parse(carried, afterRetirement, 39, "retired");
    expect(after.row.line_1_player_ids).toBeNull();

    const wrongClock = await parse(carried, later, 40, "saved", early);
    expect(wrongClock.row.line_1_player_ids).toBeNull();
    expect(wrongClock.rpc).not.toHaveBeenCalled();

    const initial = await parse(carried.replace("JHughes", "J. Hughes"), later, 34, "unsaved");
    expect(initial.row.line_1_player_ids).toContain(JACK_HUGHES_ID);
    const defense = await parse("New Jersey Devils lines:\n\nDefense:\nL. Hughes - Hamilton", later, 35, "unsaved");
    expect(defense.row.pair_1_player_ids).toContain(LUKE_HUGHES_ID);
    const canonical = await parse(carried.replace("JHughes", "Jack Hughes"), later, 36, "unsaved");
    expect(canonical.row.line_1_player_ids).toContain(JACK_HUGHES_ID);

    for (const [text, state] of [
      [carried, "traded"], [carried, "namesake"], ["New Jersey Devils lines:\n\nDefense:\nJHughes - Hamilton", "saved"],
      ["#NJDevils: JHughes will skate tomorrow.", "saved"],
    ] as const) {
      const blocked = await parse(text, later, 37, state);
      expect(blocked.row.line_1_player_ids ?? []).not.toContain(JACK_HUGHES_ID);
      expect(blocked.row.pair_1_player_ids ?? []).not.toContain(JACK_HUGHES_ID);
      expect(blocked.source.matchedPlayerIds).not.toContain(JACK_HUGHES_ID);
    }
    const injuryText = "New Jersey Devils: JHughes will not play tonight.";
    const subjectStart = injuryText.indexOf("JHughes");
    const eventResult = (value: Awaited<ReturnType<typeof parse>>) =>
      (value.source.metadata?.interpretation as TweetInterpretation | undefined)?.events ?? [];
    const injury = await parse(injuryText, later, 43, "saved", later, null);
    expect(eventResult(injury)).toContainEqual(expect.objectContaining({
      playerId: JACK_HUGHES_ID, teamId: 1, kind: "injury", availability: "out",
      claimAnchor: expect.objectContaining({ subjectSpan: { start: subjectStart, end: subjectStart + "JHughes".length, text: "JHughes" } }),
    }));
    for (const [index, text] of [
      injuryText.replace("JHughes", "XJHughes"),
      "New Jersey Devils: JHughes signed a jersey.",
      "JHughes will not play tonight. #NJD",
      injuryText + " JHughes Yesterday.",
    ].entries()) {
      const blocked = await parse(text, later, 44 + index, "saved", later, null);
      expect(eventResult(blocked).some((event) => event.playerId === JACK_HUGHES_ID)).toBe(false);
    }

    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED", "false");
    expect(eventResult(await parse(injuryText, later, 49, "saved", later, null))).toHaveLength(0);
    const disabled = await parse(carried, later, 41, "saved");
    expect(disabled.row.line_1_player_ids).toBeNull();
    expect(disabled.rpc).not.toHaveBeenCalled();
    expect((await parse(carried.replace("JHughes", "J. Hughes"), later, 42, "saved")).row.line_1_player_ids)
      .toContain(JACK_HUGHES_ID);
  });

  it("uses half-open membership intervals at Postgres precision on the original, with historical aliases and one season read", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const db = lineTestDatabase({
      rosters: [roster(4, 100, "2026-07-01T04:00:00Z", trade), roster(21, 100, trade),
        roster(4, 101, before), roster(21, 101, before),
        { ...roster(4, 102, before), is_current: false }, roster(4, 103, "2026-11-20T04:00:00Z")],
      tweet_player_memberships: ["camp", "roster", "organization"].map((kind, index) => ({
        team_id: 21, player_id: 200 + index, season_id: seasonId, membership_kind: kind, verified_at: before, expires_at: trade, players,
      })),
      lineup_player_name_aliases: [
        { team_id: null, player_id: 100, alias: "After", updated_at: trade },
        { team_id: null, player_id: 100, alias: "Before", updated_at: before },
      ],
    });
    const exactFrom = db.from;
    const supabase = { from: (table: string) => {
      const q = exactFrom(table);
      if (table === "lineup_player_name_aliases") q.or = () => q;
      return q;
    } };
    const loader = createLineSourceRosterContext(supabase, teams, "2026-11-19");
    const current = event(trade);
    const first = await loader.forReport(current);
    expect(first.inferencePublishedAt).toBe(trade);
    expect(first.rosterByTeam.get(21)?.map((p) => p.playerId)).toEqual([100]);
    expect(first.inferenceRosterByTeam?.get(21)?.find((p) => p.playerId === 100)?.aliases).toEqual(["After", "Before"]);
    const quoted = await loader.forReport(current, {
      snapshotDate: "2026-11-18", nhlFilterStatus: "rejected_ambiguous", primaryTextSource: "quoted_oembed", quotedTweetId: "56789", quotedAuthorHandle: "bellefraser1",
      metadata: { quotedRetrievalStatus: "x_api_success", quotedPostedAt: before },
    });
    expect(quoted.inferencePublishedAt).toBe(before);
    expect(quoted.rosterByTeam.get(4)?.map((p) => p.playerId)).toEqual([100]);
    expect(quoted.rosterByTeam.get(21)?.map((p) => p.playerId)).toEqual([200, 201, 202]);
    expect(quoted.inferenceRosterByTeam?.get(21)?.map((p) => p.playerId)).toEqual([101, 201]);
    expect(quoted.inferenceRosterByTeam?.get(4)?.find((p) => p.playerId === 100)?.aliases).toEqual(["Before"]);
    expect(quoted.inferenceRosterByTeam?.get(4)?.some((p) => p.playerId === 101)).toBe(true);
    expect(exactFrom.mock.calls.filter(([table]) => table === "rosters")).toHaveLength(1);

    const wrapperOnly = { ...current, text: "RT @Reporter: JLF is skating." };
    const wrapper = await loader.forReport(wrapperOnly);
    expect(wrapper.inferenceRosterByTeam).toBeUndefined();
    expect(wrapper.inferencePublishedAt).toBeUndefined();
    const crossLinkedQuote = await loader.forReport(current, {
      snapshotDate: "2026-11-18", nhlFilterStatus: "rejected_ambiguous", primaryTextSource: "quoted_oembed",
      quotedTweetId: "2049560345441206272", quotedTweetUrl: "https://x.com/reporter/status/2108958735309865096",
    });
    expect(crossLinkedQuote.inferencePublishedAt).toBeUndefined();
  });

  it("uses a prospective alias only after the original clock and in its independently supported defense pair", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const clubs = buildTeamDirectory([{ id: 17, name: "Detroit Red Wings", abbreviation: "DET", logo: "" }]);
    const effective = "2026-11-19T00:06:47.259001Z";
    const early = "2026-11-19T00:06:47.259000Z";
    const text = "#LGRW Lineup\n\nDefense:\nAn. Johansson - Seider";
    const db = lineTestDatabase({
      rosters: [{ ...roster(17, 8483679, before), players: { fullName: "Anton Johansson", lastName: "Johansson", position: "D" } },
        { ...roster(17, 8481542, before), players: { fullName: "Moritz Seider", lastName: "Seider", position: "D" } }],
      lineup_player_name_aliases: [{ source: "prospective_review", alias: "An. Johansson", position_group: "D",
        player_id: 8483679, team_id: 17, created_at: effective, updated_at: effective }],
    });
    const loader = createLineSourceRosterContext({ from(table: string) {
      const q = db.from(table);
      if (table === "lineup_player_name_aliases") q.or = () => q;
      return q;
    } }, clubs, "2026-11-18");
    const id = "2123206314331652489", url = "https://x.com/DFOFantasy/status/" + id;
    async function parse(posted: string, body: string) {
      const report = { ...event(posted, "DFOFantasy"), text: body, link_to_tweet: url, tweet_id: id,
        raw_payload: { provider: "fxtwitter", fx: { id, author: { screen_name: "DFOFantasy" }, raw_text: { text: body } } } };
      const context = await loader.forReport(report);
      const source = buildLinesCccSourceFromIftttEvent({event: report, teams: clubs, snapshotDate: "2026-11-18", ...context});
      return (source.metadata?.interpretation as TweetInterpretation).units.filter(unit => unit.situation === "es_defense");
    }
    expect(await parse(early, text)).toEqual([]);
    expect(await parse(effective, text)).toMatchObject([{ players: [{ playerId: 8483679 }, { playerId: 8481542 }] }]);
    expect(await parse(effective, text.replace("Defense:", "Forwards:"))).toEqual([]);
    expect(await parse(effective, text.replace("Defense:", "Opponents:"))).toEqual([]);
  });

  it("reads a saved prospective forward token only in an original, supported forward line", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const clubs = buildTeamDirectory([
      { id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" },
      { id: 8, name: "Montréal Canadiens", abbreviation: "MTL", logo: "" },
    ]);
    const id = "2121748936939786378", url = "https://x.com/bellefraser1/status/" + id;
    const posted = tweetPublicationFromUrl(url)!;
    const text = "Bruins warmup lines:\n\nForwards:\nMittlestadt-E. Lindholm-Khusnutdinov";
    const members = [
      [8479999, "Casey Mittelstadt", "C"],
      [8477496, "Elias Lindholm", "C"],
      [8482177, "Marat Khusnutdinov", "C"],
    ] as const;
    const boston = members.map(([playerId, name, position]) => ({
      ...roster(6, playerId, "2026-07-01T04:00:00Z"),
      players: { fullName: name, lastName: name.split(" ").at(-1)!, position },
    }));
    const saved = { source: "prospective_review", alias: "Mittlestadt", position_group: "F", player_id: 8479999,
      team_id: 6, created_at: posted, updated_at: posted };

    async function parse({ body = text, when = posted as string | null, alias = saved, byline = "bellefraser1", conflictingTeam = false, extraSurname = "" } = {}) {
      const db = lineTestDatabase({
        rosters: [...boston, ...(conflictingTeam ? [{ ...boston[0]!, teamId: 8 }] : []),
          ...(extraSurname ? [{ ...roster(6, 9456789, "2026-11-13T00:00:00Z"),
            players: { fullName: "Test " + extraSurname, lastName: extraSurname, position: "C" } }] : [])],
        lineup_player_name_aliases: [alias],
      });
      const report = { ...event(when, "bellefraser1"), text: body, link_to_tweet: url, tweet_id: id,
        raw_payload: { provider: "fxtwitter", fx: { id, author: { screen_name: byline },
          raw_text: { text: body }, created_timestamp: Math.floor(Date.parse(posted) / 1000) } } };
      const loader = createLineSourceRosterContext({ from(table: string) {
        const q = db.from(table);
        if (table === "lineup_player_name_aliases") q.or = () => q;
        return q;
      } }, clubs, "2026-11-14");
      const context = await loader.forReport(report);
      expect(context.rosterByTeam.get(6)?.some(player => player.roleAliases?.some(name => name.alias === alias.alias))).toBe(false);
      return buildLinesCccSourceFromIftttEvent({ event: report, teams: clubs, snapshotDate: "2026-11-14", ...context });
    }
    const valid = await parse();
    const units = (valid.metadata?.interpretation as TweetInterpretation).units;
    expect(units).toMatchObject([{ situation: "es_forward", complete: true, players: members.map(([playerId]) => ({ playerId })) }]);
    expect(units[0]?.evidence.map(span => text.slice(span.start, span.end))).toEqual(["Mittlestadt", "E. Lindholm", "Khusnutdinov"]);
    expect(valid.matchedPlayerIds).toContain(8479999);

    const after = posted.replace(/Z$/, "001Z");
    for (const options of [
      { alias: { ...saved, created_at: after, updated_at: after } },
      { alias: { ...saved, updated_at: after } },
      { alias: { ...saved, team_id: 8 } },
      { alias: { ...saved, position_group: "D" } },
      { alias: { ...saved, alias: "Mittlestadt-E. Lindholm-Khusnutdinov" } },
      { conflictingTeam: true },
      { extraSurname: "Mittelstadt" },
      { extraSurname: "Mittletsadt" },
      { when: null },
      { byline: "otherauthor" },
      { body: text.replace("Forwards:", "Defense:") },
      { body: text.replace("Forwards:", "Opponents:") },
      { body: "Bruins: Mittlestadt is skating today." },
      { body: text.replace("-Khusnutdinov", "") },
    ]) {
      const source = await parse(options);
      const reading = source.metadata?.interpretation as TweetInterpretation;
      expect(source.matchedPlayerIds).not.toContain(8479999);
      expect([...reading.units, ...(reading.excludedUnits ?? [])].flatMap(unit => unit.players.map(player => player.playerId))).not.toContain(8479999);
      expect(reading.events?.map(player => player.playerId)).not.toContain(8479999);
    }
  });

  it("withholds future manual, role and registry names from ordinary injury events and initials", async () => {
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED", "true");
    const clubs = buildTeamDirectory([{ id: 17, name: "Detroit Red Wings", abbreviation: "DET", logo: "" }]);
    const db = lineTestDatabase({
      rosters: ["Michael Brandsegg-Nygård", "Dylan Larkin", "Lucas Raymond"].map((name, index) => ({
        ...roster(17, index + 1, "2026-07-01T04:00:00Z"), players: { fullName: name, lastName: name.split(" ").at(-1), position: "C" },
      })),
      lineup_player_name_aliases: [
        { player_id: 2, team_id: 17, alias: "MBN", updated_at: trade },
        { player_id: 2, team_id: 17, alias: "RoleLater", position_group: "F", updated_at: trade },
        { player_id: 2, team_id: 17, alias: "RoleNow", position_group: "F", updated_at: before },
      ],
      fhfh_player_identities: [
        { id: 10, nhl_player_id: 2, canonical_name: "OldFull", verification_status: "verified", verified_at: before, updated_at: before },
        { id: 11, nhl_player_id: 3, canonical_name: "Unexpected", verification_status: "verified", verified_at: trade, updated_at: before },
      ],
      fhfh_player_identity_aliases: [
        { id: 71, fhfh_player_id: 10, alias: "Nugget", verification_status: "verified", updated_at: trade },
        { id: 72, fhfh_player_id: 10, alias: "Ghost", verification_status: "verified" },
        { id: 73, fhfh_player_id: 10, alias: "Larks", verification_status: "verified", updated_at: before },
        { id: 74, fhfh_player_id: 11, alias: "Wingspan", verification_status: "verified", updated_at: before },
      ],
    });
    const loader = createLineSourceRosterContext({ from: (table: string) => {
      const q = db.from(table);
      if (table === "lineup_player_name_aliases") q.or = () => q;
      return q;
    } }, clubs, "2026-11-18");
    const raw = event(before, "AnsarKhanMLive");
    const context = await loader.forReport(raw);
    for (const directory of [context.rosterByTeam, context.inferenceRosterByTeam!]) {
      expect(directory.get(17)?.find((p) => p.playerId === 2)).toMatchObject({
        aliases: ["OldFull", "Larks"], roleAliases: [{ alias: "RoleNow", role: "es_forward" }],
      });
      expect(directory.get(17)?.find((p) => p.playerId === 3)?.aliases).toEqual([]);
    }
    const eventsFor = async (name: string) => {
      const report = { ...raw, text: `Detroit Red Wings: ${name} will not play tonight due to injury.` };
      const source = buildLinesCccSourceFromIftttEvent({ event: report, teams: clubs, snapshotDate: "2026-11-18", ...context });
      const { candidate } = await loader.refresh(report, source, new Map());
      return (candidate.metadata?.interpretation as TweetInterpretation).events?.map((e) => e.playerId);
    };
    expect(await eventsFor("MBN")).toEqual([1]);
    expect(await eventsFor("Larks")).toEqual([2]);
    for (const name of ["Nugget", "Ghost", "Unexpected", "Wingspan"]) expect(await eventsFor(name)).toEqual([]);
    const after = await loader.forReport({ ...raw, tweet_created_at: trade });
    expect(after.rosterByTeam.get(17)?.find((p) => p.playerId === 2)?.aliases).toEqual(["OldFull", "Nugget", "Larks", "MBN"]);
  });

  it("uses prior distinct single-team originals only for an unreviewed byline and honours negative reviews", async () => {
    const previous = "2026-11-18T12:00:00Z";
    const sample = (id: string, author = "rinkreport", team = "COL") => ({
      status: "observed", nhl_filter_status: "accepted", classification: "lineup", snapshot_date: "2026-11-17",
      capture_key: id, provenance: { originalTweetId: id, originalAuthor: author }, labels: [team], team_abbreviation: team,
      observed_at: previous, updated_at: previous, tweet_posted_at: previous,
    });
    const db = lineTestDatabase({ rosters: [roster(21, 100, "2026-08-01T10:00:00Z")], line_source_snapshots: [
      sample("100"), sample("101"), sample("101"), sample("102", "differentauthor"), sample("12345"),
      { ...sample("104"), labels: ["PHI", "COL"] }, { ...sample("105"), observed_at: "2026-11-19T12:00:00Z" },
    ] });
    const supabase = { from: (table: string) => {
      const q = db.from(table);
      if (table === "line_source_snapshots") {
        q.or = () => q; // The fixture has projected JSON bylines; the reader rechecks them after the SQL filter.
        q.abortSignal = () => q;
      }
      return q;
    } };
    const get = async (author: string, loader = createLineSourceRosterContext(supabase, teams, "2026-11-19"),
      text = "JLF is skating.", when = before) => {
      const raw = { ...event(when, author), text };
      const base = buildLinesCccSourceFromIftttEvent({ event: raw, teams, snapshotDate: "2026-11-18", ...await loader.forReport(raw) });
      const { candidate } = await loader.refresh(raw, base, new Map());
      return candidate;
    };
    const reason = (source: Awaited<ReturnType<typeof get>>) =>
      (source.metadata?.name_inference_review as { reason: string }[])[0]?.reason;
    expect(reason(await get("rinkreport"))).toBe("team_unresolved");
    db.tables.line_source_snapshots!.push({ ...sample("106", "other"), primary_text_source: "quoted_oembed",
      quoted_tweet_id: "999", quoted_author_handle: "rinkreport" } as any);
    const loader = createLineSourceRosterContext(supabase, teams, "2026-11-19");
    const inferred = await get("rinkreport", loader);
    expect(reason(inferred)).toBe("beat_only");
    const reads = db.from.mock.calls.filter(([t]) => t === "line_source_snapshots").length;
    expect(reason(await get("rinkreport", loader, undefined, "2026-11-18T10:00:00Z"))).toBe("team_unresolved");
    await get("FHFHockey");
    await get("GameDayLines");
    const { BEAT_REPORTER_REVIEWS } = await import("lib/lines/beatReporters");
    await get(BEAT_REPORTER_REVIEWS.find((row) => row.verdict === "not_beat")!.handle);
    await get("rinkreport", loader, "#Avs lines: JLF is skating.");
    await get("rinkreport", loader, "Practice this morning.");
    expect(db.from.mock.calls.filter(([t]) => t === "line_source_snapshots")).toHaveLength(reads);
    const broken = { from: (table: string) => {
      if (table === "line_source_snapshots") throw Error("offline");
      return supabase.from(table);
    } };
    const failed = await get("rinkreport", createLineSourceRosterContext(broken, teams, "2026-11-19"));
    expect(reason(failed)).toBe("team_unresolved");
    expect(failed.metadata?.inferred_beat_history_status).toBe("unavailable");
    db.tables.line_source_snapshots!.push(sample("501", "leaguebeat", "COL"), sample("502", "leaguebeat", "PHI"), sample("503", "leaguebeat", "TOR"));
    expect(reason(await get("leaguebeat"))).toBe("team_unresolved");
    db.tables.rosters!.push(...[4, 21].map((team, i) => ({ ...roster(team, 300 + i, "2026-08-01T10:00:00Z"),
      players: { fullName: i ? "James Lee Smith" : "John Luke Smith", lastName: "Smith", position: "C" } })));
    const ambiguity = createLineSourceRosterContext(supabase, teams, "2026-11-19");
    for (const [token, expected] of [["Smith", "ambiguous_name"], ["JLS", "ambiguous_initials"]]) {
      const source = await get("rinkreport", ambiguity, `${token} will not play tonight due to injury.`);
      expect(source.metadata?.name_inference_review).toEqual(expect.arrayContaining([
        expect.objectContaining({ rawName: token, teamId: 21, reason: expected, candidatePlayerIds: [300, 301] }),
      ]));
      expect((source.metadata?.interpretation as TweetInterpretation | undefined)?.events ?? []).toEqual([]);
    }
    for (const author of ["reporta", "reportb", "reportc", "reportd"]) await get(author, loader);
    const overBudget = await get("reporte", loader);
    expect(overBudget.metadata?.inferred_beat_history_status).toBe("budget_reached");
  });
});
