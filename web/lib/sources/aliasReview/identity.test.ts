// @vitest-environment node
import { expect, it, vi } from "vitest";
import type { ReviewDependency } from "./contracts";
import { createAliasIdentityQualifier, qualifyAliasTarget } from "./identity";
import { bindAliasOriginal } from "./original";
import {
  CASEY_ID, JACK_HUGHES_ID, LUKE_HUGHES_ID, LUKE_MITTELSTADT_ID, caseyOriginals, fixtureAliasOriginal,
  fixtureIdentityMembership, fixtureIdentityPlayers, fixtureStatusId, identitySeason, membershipStart,
} from "../fixtures/groupedAliasIdentityFixture";

type Row = Record<string, any>;
function offlineDb(tables: Record<string, Row[]>, fault?: (spec: ReviewDependency, offset: number) => boolean) {
  return { rpc: vi.fn(async (_: string, { p_dep: spec, p_offset: offset, p_limit: limit }:
    { p_dep: ReviewDependency; p_offset: number; p_limit: number }) => {
    if (fault?.(spec, offset)) return { data: null, error: { message: "Missing evidence page" } };
    const rows = (tables[spec.table] ?? []).filter(row => Object.entries(spec.where).every(([field, value]) =>
      Array.isArray(value) ? value.includes(row[field]) : row[field] === value));
    return { data: { rows: rows.slice(offset, offset + limit), revision: "a".repeat(64), total: rows.length }, error: null };
  }) };
}
const datedRosters = fixtureIdentityPlayers.map(player => fixtureIdentityMembership(player.id, player.club));
const compact = caseyOriginals[0].body;
function withSources(sources: ReturnType<typeof fixtureAliasOriginal>[], tables: Record<string, Row[]> = {}) {
  return { line_source_snapshots: sources.map(source => source.capture), rosters: datedRosters, players: fixtureIdentityPlayers, ...tables };
}

it("qualifies both Casey originals from their own conditional target clause and keeps the control occurrences open", async () => {
  const sources = caseyOriginals.map((fixture, i) => fixtureAliasOriginal(fixture.body, fixture.literal, i + 1));
  const conflicting = fixtureAliasOriginal(compact.replace("play tomorrow", "play for Montréal tomorrow"), "Mittelstadt", 3);
  const history = fixtureAliasOriginal(compact.replace("play tomorrow", "played last year"), "Mittelstadt", 4);
  const tagged = fixtureAliasOriginal("Marco Sturm says he’s hoping Mittelstadt plays tomorrow.#NHLBruins", "Mittelstadt", 5);
  const undated = fixtureAliasOriginal(compact, "Mittelstadt", 6);
  undated.capture.tweet_posted_at = null;
  const db = offlineDb(withSources([...sources, conflicting, history, tagged, undated]));
  const qualify = createAliasIdentityQualifier(db);
  for (const [index, source] of sources.entries()) {
    const proof = await qualify(source.row, CASEY_ID);
    expect(proof).toMatchObject({ classification: "eligible", teamId: 6, role: null, reusable: null,
      reason: expect.stringContaining("conditional") });
    expect(proof.original).toMatchObject({ ...caseyOriginals[index], originalId: source.capture.tweet_id, carrierId: null,
      captureKey: source.capture.capture_key, author: source.capture.source_handle, revision: source.capture.updated_at, units: "utf16" });
    expect(await qualify(source.row, LUKE_MITTELSTADT_ID)).toMatchObject({ classification: "held", teamId: 6 });
  }
  expect(await qualify(conflicting.row, CASEY_ID)).toMatchObject({ classification: "held", reason: expect.stringContaining("different teams") });
  expect(await qualify(history.row, CASEY_ID)).toMatchObject({ classification: "held", reason: expect.stringContaining("earlier period") });
  expect(await qualify(tagged.row, CASEY_ID)).toMatchObject({ classification: "held", reason: expect.stringContaining("no independent NHL club") });
  expect(await qualify(undated.row, CASEY_ID)).toMatchObject({ classification: "unavailable", reason: expect.stringContaining("clocks") });
  expect(db.rpc.mock.calls.filter(([, params]) => params.p_dep.table === "rosters")).toHaveLength(1);
  const missing = offlineDb(withSources(sources, { rosters: datedRosters.filter(row => row.playerId !== CASEY_ID) }));
  expect(await qualifyAliasTarget(missing, sources[0]!.row, CASEY_ID)).toMatchObject({ classification: "held", reason: expect.stringContaining("no verified membership") });
});

it("binds the credited quote and refuses a substituted carrier, role, body or ambiguous legacy span", async () => {
  const fixture = fixtureAliasOriginal(compact, "Mittelstadt", 10);
  const { row, capture } = fixture;
  const originalId = capture.tweet_id;
  const carrierId = fixtureStatusId(capture.tweet_posted_at!, 99);
  Object.assign(capture, { tweet_id: carrierId, tweet_url: "https://x.com/fixture99/status/" + carrierId,
    quoted_tweet_url: capture.source_url, quoted_tweet_id: originalId, quoted_author_handle: capture.source_handle,
    quoted_raw_text: compact, quoted_enriched_text: compact, raw_text: "Carrier remark about Mittelstadt", primary_text_source: "quoted_oembed" });
  row.tweet_id = carrierId;
  const db = offlineDb(withSources([fixture]));
  expect((await bindAliasOriginal(db, row)).original).toMatchObject({ originalId, carrierId, role: "quote", body: compact });
  for (const invalid of [
    { ...row, context_text: compact.replace("tomorrow", "today") },
    { ...row, metadata: { ...row.metadata, sourceRole: "primary" } },
    { ...row, tweet_id: "unrelated" },
    { ...row, metadata: { ...row.metadata, sourceHash: "wrong" } },
  ]) expect((await bindAliasOriginal(db, invalid)).original).toBeNull();
  const repeated = fixtureAliasOriginal("Mittelstadt and Mittelstadt", "Mittelstadt", 11);
  repeated.row.metadata = { captureKey: repeated.capture.capture_key };
  expect(await bindAliasOriginal(offlineDb(withSources([repeated])), repeated.row)).toMatchObject({ original: null, held: true });
});

it("uses the printed NJD role and requires separate evidence to save the exact novel Hughes spelling", async () => {
  const forward = "New Jersey Devils lines:\n\nForwards:\nBratt - SPELLING - Meier";
  const rows = [
    fixtureAliasOriginal(forward.replace("SPELLING", "J. Hughes"), "J. Hughes", 13),
    fixtureAliasOriginal("NJD lines:\n\nDefense:\nL. Hughes - Hamilton", "L. Hughes", 14),
    fixtureAliasOriginal(forward.replace("SPELLING", "Jack Hughes"), "Jack Hughes", 15),
    fixtureAliasOriginal("New Jersey Devils note: Hughes will play tomorrow.", "Hughes", 16),
    fixtureAliasOriginal(forward.replace("SPELLING", "JHughes") + "\n\nJack Hughes is listed as JHughes.", "JHughes", 17),
    fixtureAliasOriginal(forward.replace("SPELLING", "JHughes"), "JHughes", 18),
  ];
  const legacy = { id: "prior", alias: "J. Hughes", normalized_alias: "j. hughes", source: "manual", team_id: 1, player_id: JACK_HUGHES_ID,
    position_group: "F", created_at: membershipStart, updated_at: membershipStart };
  const qualify = createAliasIdentityQualifier(offlineDb(withSources(rows, { lineup_player_name_aliases: [legacy] })));
  expect(await qualify(rows[0]!.row, JACK_HUGHES_ID)).toMatchObject({ classification: "eligible", role: "es_forward", reusable: null });
  expect(await qualify(rows[1]!.row, LUKE_HUGHES_ID)).toMatchObject({ classification: "eligible", role: "es_defense", reusable: null });
  expect(await qualify(rows[2]!.row, JACK_HUGHES_ID)).toMatchObject({ classification: "eligible", reusable: null });
  expect(await qualify(rows[3]!.row, JACK_HUGHES_ID)).toMatchObject({ classification: "held", reusable: null });
  expect(await qualify(rows[4]!.row, JACK_HUGHES_ID)).toMatchObject({ classification: "eligible", reusable: {
    alias: "JHughes", normalized: "jhughes", playerId: JACK_HUGHES_ID, teamId: 1, positionGroup: "F",
  } });
  expect(await qualify(rows[5]!.row, JACK_HUGHES_ID)).toMatchObject({ classification: "eligible", reusable: null });
});

it("considers the 501st candidate and refuses an incomplete candidate read", async () => {
  const source = fixtureAliasOriginal("BOS update: Mittelstadt will play tomorrow.", "Mittelstadt", 21);
  const names = Array.from({ length: 500 }, (_, i) => ({ id: i + 10_000_000, fullName: "Player " + i + " Mittelstadt",
    lastName: "Mittelstadt", position: "C" }));
  const rosters = [fixtureIdentityMembership(CASEY_ID, 6), ...names.map((name, index) => fixtureIdentityMembership(name.id, index === 499 ? 6 : 8))];
  const make = (count: number) => withSources([source], { rosters: rosters.slice(0, count), players: [...fixtureIdentityPlayers, ...names] });
  expect((await qualifyAliasTarget(offlineDb(make(500)), source.row, CASEY_ID)).classification).toBe("eligible");
  expect((await qualifyAliasTarget(offlineDb(make(501)), source.row, CASEY_ID)).classification).toBe("held");
  const fault = offlineDb(make(501), (spec, offset) => spec.table === "players" && spec.where.lastName === "Mittelstadt" && offset === 400);
  expect((await qualifyAliasTarget(fault, source.row, CASEY_ID)).classification).toBe("unavailable");
});

it("also checks a normalized namesake outside the exact surname cohort on the labelled club", async () => {
  const source = fixtureAliasOriginal("BOS update: Mittelstadt will play tomorrow.", "Mittelstadt", 23);
  const accentVariant = { id: 9480002, fullName: "Test Míttelstadt", lastName: "Míttelstadt", position: "C" };
  const tables = withSources([source], { players: [...fixtureIdentityPlayers, accentVariant],
    rosters: [...datedRosters, fixtureIdentityMembership(accentVariant.id, 6)] });
  expect(await qualifyAliasTarget(offlineDb(tables), source.row, CASEY_ID)).toMatchObject({ classification: "held",
    reason: expect.stringContaining("Another dated player") });
});

it.each(["rosters", "tweet_player_memberships"])("considers the 1,001st membership in %s and holds when its page is missing", async table => {
  const source = fixtureAliasOriginal("BOS update: Mittelstadt will play tomorrow.", "Mittelstadt", 22);
  const padding = Array.from({ length: 999 }, (_, i) => fixtureIdentityMembership(11_000_000 + Math.floor(i / 32), 1 + i % 32, "2026-11-01T00:00:00Z"));
  const memberships = [fixtureIdentityMembership(CASEY_ID, 6), ...padding, fixtureIdentityMembership(LUKE_MITTELSTADT_ID, 6)];
  const players = [...fixtureIdentityPlayers, ...Array.from({ length: 32 }, (_, i) => ({ id: 11_000_000 + i, fullName: "Padding " + i + " Mittelstadt", lastName: "Mittelstadt", position: "D" }))];
  const make = (count: number) => withSources([source], {
    rosters: table === "rosters" ? memberships.slice(0, count) : [], players,
    tweet_player_memberships: table === "tweet_player_memberships" ? memberships.slice(0, count).map(row => ({
      player_id: row.playerId, team_id: row.teamId, season_id: identitySeason, membership_kind: "roster",
      source_url: "https://fixture.local/roster", verified_at: row.created_at, expires_at: row.ended_at,
    })) : [],
  });
  expect((await qualifyAliasTarget(offlineDb(make(1000)), source.row, CASEY_ID)).classification).toBe("eligible");
  expect((await qualifyAliasTarget(offlineDb(make(1001)), source.row, CASEY_ID)).classification).toBe("held");
  const fault = offlineDb(make(1001), (spec, offset) => spec.table === table && offset === 1000);
  expect((await qualifyAliasTarget(fault, source.row, CASEY_ID)).classification).toBe("unavailable");
});
