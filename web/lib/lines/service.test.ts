import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { NextApiRequest, NextApiResponse } from "next";
import ProjectedLineups from "components/LineCombinations/ProjectedLineups";
import projected from "pages/api/v1/lines/projected";
import type { GameLinesResponse, LineClaim } from "./types";
const routeDb = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("lib/supabase/server", () => ({ default: routeDb }));
vi.mock("./officialPowerPlay", () => ({ readOfficialPowerPlay: async () => [] }));
vi.mock("./gameState", async (load) => ({ ...await load<object>(), observeLineGame: async (game: unknown) => game }));
import { buildSourceFeed, latestLineGameStates, publicClaim, readGameLines, readReportGames } from "./service";
import { reconcileEntry } from "./reconcile";
import { RELAY_ACCOUNTS } from "./authority";
import { lineTestDatabase } from "./testDatabase";
import { fixtureClaim, fixtureDecisionEvidence, fixtureGame, fixtureNext, fixtureNow, fixturePP, fixtureResponse, fixtureUnit } from "./testFixtures";

export function serviceDatabase() {
  const response = fixtureResponse();
  const row = (game: typeof fixtureGame) => ({ id: game.id, date: game.date, startTime: game.scheduledStart, homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId, home: { abbreviation: game.homeAbbreviation }, away: { abbreviation: game.awayAbbreviation } });
  return lineTestDatabase({
    games: [row(fixtureGame), row(fixtureNext)],
    line_game_state_observations: [fixtureGame, fixtureNext].map((game) => ({ game_id: game.id, state_id: `state${game.id}`, observed_at: game.observedAt, payload: game })),
    line_claim_revisions: [fixtureClaim(), fixturePP(1), fixturePP(2), fixtureClaim("unknown", { gameId: null, reviewReasons: ["missing_timezone"] })].map((claim) => ({ team_id: claim.teamId, claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim })),
    line_entry_revisions: [{ entry_id: response.teams[0]!.entry!.id, team_id: 14, game_id: fixtureGame.id, revision: 1, payload: response.teams[0]!.entry }],
    line_pp_decisions: [],
  });
}
beforeEach(() => { vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "true"); vi.stubEnv("LINES_OBSERVATIONS_ENABLED", "true"); vi.stubEnv("LINES_PP_CARRY_FORWARD_ENABLED", "true"); });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });
describe("shared game/team response", () => {
  it("uses stored live or final state for the reports picker after Eastern midnight", async () => {
    const db = serviceDatabase(), now = "2026-10-02T04:10:00Z";
    const state = db.tables.line_game_state_observations![0]!.payload;
    state.observedAt = now;
    expect((await readReportGames(db, { teamId: 14, now }))?.selectedGameId).toBe(fixtureGame.id);
    state.phase = "final";
    expect((await readReportGames(db, { teamId: 14, now }))?.selectedGameId).toBe(fixtureNext.id);
    expect(await readReportGames(db, { teamId: 99, gameId: fixtureGame.id, now })).toBeNull();
    expect(db.writes).toEqual([]);
  });
  it("serves corrected entry, timestamped live changes and next-game carry through the team page, then recovers its frozen entry", async () => {
    const db = serviceDatabase();
    const row = (claim: LineClaim) => ({ team_id: claim.teamId, claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim });
    const original = "https://x.com/fixtureauthor/status/123";
    const oldF1 = fixtureClaim("old-F1", { originalIdentity: original, version: "2026-11-06.1:selector" });
    const oldF2 = { ...oldF1, id: "old-F2", unit: fixtureUnit(["A", "B", "C"], "es_forward", 2) };
    const freshF1 = { ...oldF1, id: "new-F1", version: "2026-11-16.2:selector",
      time: { ...oldF1.time, interpretedAt: "2026-10-01T22:36:30Z" } };
    db.tables.line_claim_revisions = [oldF1, oldF2, freshF1].map(row);
    db.tables.line_entry_revisions = [];
    db.tables.line_entry_revisions.push({ game_id: fixtureGame.id, team_id: 14, revision: 1,
      payload: reconcileEntry({ game: fixtureGame, teamId: 14, claims: [oldF1, oldF2, freshF1], previous: null, now: fixtureNow }) });
    routeDb.from.mockImplementation(db.from);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(fixtureNow));
    const responses: GameLinesResponse[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      const request = new URL(url, "http://localhost");
      expect(request.pathname).toBe("/api/v1/lines/projected");
      await projected({ method: "GET", query: Object.fromEntries(request.searchParams) } as NextApiRequest,
        { setHeader() {}, json(value: GameLinesResponse) { responses.push(value); } } as unknown as NextApiResponse);
      return { ok: true, json: () => responses.at(-1) };
    });
    const openTeam = () => render(createElement(ProjectedLineups, { teamId: 14 }));
    const page = openTeam();
    const entry = await screen.findByRole("region", { name: "TBL · Lineup entering the game" });
    expect(within(entry).getByRole("link", { name: "@fixtureauthor" }).getAttribute("href")).toBe(original);
    expect(within(entry).queryByText("A — B — C")).toBeNull();
    const team = responses.at(-1)!.teams[0]!;
    expect(team.history.map(claim => claim.id).sort()).toEqual(["new-F1", "old-F1", "old-F2"]);
    expect(team.entry?.units.map(unit => unit.claims[0]!.id)).toEqual(["new-F1"]);
    expect(team.entry?.cutoff).toBe(fixtureGame.actualStart);
    const ppSource = "https://x.com/fixtureauthor/status/124";
    const pp = fixturePP(1, { sourceUrl: ppSource, originalIdentity: ppSource });
    db.tables.line_claim_revisions.push(row(pp));
    page.unmount();
    const live = openTeam();
    const updates = await screen.findByRole("tabpanel", { name: /In-game updates/ });
    expect(within(updates).getByRole("link", { name: "@fixtureauthor" }).getAttribute("href")).toBe(ppSource);
    expect(updates.querySelector("time")?.dateTime).toBe(pp.time.originalPublishedAt);
    expect(responses.at(-1)!.teams[0]!.entry?.id).toBe(team.entry?.id);
    live.unmount();
    db.tables.line_game_state_observations![0]!.payload.phase = "final";
    const following = openTeam();
    expect(await screen.findByText("Carried forward from Oct 1 · TBL at NYR")).toBeTruthy();
    const carriedPanel = screen.getByRole("heading", { name: "Power play 1" }).parentElement!;
    expect(within(carriedPanel).getByRole("link", { name: "@fixtureauthor" }).getAttribute("href")).toBe(ppSource);
    expect(carriedPanel.querySelector("time")?.dateTime).toBe(pp.time.originalPublishedAt);
    expect(responses.at(-1)!.game?.id).toBe(fixtureNext.id);
    const carried = responses.at(-1)!.teams[0]!.ppDefaults[0]!.selection!;
    expect(carried.originGameId).toBe(fixtureGame.id);
    expect(carried.claims[0]).toMatchObject({ id: pp.id, sourceUrl: ppSource, time: { originalPublishedAt: pp.time.originalPublishedAt } });
    const freshAt = "2026-10-02T01:00:30.000Z";
    vi.setSystemTime(new Date("2026-10-02T01:01:00Z"));
    const freshSource = "https://x.com/fixtureauthor/status/125";
    const fresh = fixturePP(1, { id: "next-game-pp1", sourceUrl: freshSource, originalIdentity: freshSource,
      gameId: fixtureNext.id, phase: "pregame", binding: { ...pp.binding, scheduleIdentity: fixtureNext.scheduleIdentity },
      unit: { ...pp.unit!, players: pp.unit!.players.map((p, i) => i ? p : { playerId: 76, name: "Replacement" }) },
      time: { ...pp.time, originalPublishedAt: freshAt, effectiveAt: fixtureNext.scheduledStart, interpretedAt: freshAt, ingestedAt: freshAt } });
    db.tables.line_claim_revisions.push(row(fresh));
    following.unmount();
    openTeam();
    await screen.findByText(fresh.unit!.players.map(player => player.name).join(" — "));
    const freshPanel = screen.getByRole("heading", { name: "Power play 1" }).parentElement!;
    expect(within(freshPanel).getByRole("link", { name: "@fixtureauthor" }).getAttribute("href")).toBe(freshSource);
    expect(freshPanel.querySelector("time")?.dateTime).toBe(freshAt);
    expect(within(freshPanel).queryByText(/Carried forward/)).toBeNull();
    const superseded = responses.at(-1)!;
    expect(superseded.teams[0]!.ppDefaults[0]!.selection).toMatchObject({
      designation: "reported", originGameId: fixtureNext.id, claims: [{ id: fresh.id, sourceUrl: freshSource, time: { originalPublishedAt: freshAt } }],
      unit: { players: fresh.unit!.players },
    });
    expect(carried.unit.players).toEqual(pp.unit!.players);
    fireEvent.change(screen.getByLabelText("Game"), { target: { value: String(fixtureGame.id) } });
    await screen.findByRole("region", { name: "TBL · Lineup entering the game" });
    expect(responses.at(-1)!.teams[0]!.entry?.id).toBe(team.entry?.id);
    expect(db.writes).toEqual([]);
  });
  it("keeps a relay clock out of the raw feed's original publication field", async () => {
    const db = serviceDatabase();
    const claim: LineClaim = db.tables.line_claim_revisions![0]!.payload;
    claim.time.originalPublishedAt = null;
    const feed = (await readGameLines(db, { teamId: 14, now: fixtureNow })).teams[0]!.feed;
    expect(feed.find(item => item.claimIds.includes(claim.id))).toMatchObject({ publishedAt: null, ingestedAt: claim.time.ingestedAt });
  });
  it("retires only an older game-binding notice for the exact PP five now on display", async () => {
    const db = serviceDatabase(), bound = fixturePP(1);
    const pending: LineClaim = { ...bound, id: "pending", gameId: null, explicit: false,
      time: { ...bound.time, interpretedAt: "2026-10-01T22:36:30Z" },
      binding: { ...bound.binding, status: "unresolved", scheduleIdentity: null, evidence: ["no_game_binding_evidence"] },
      reviewReasons: ["no_game_binding_evidence", "binding_decision_unverified"] };
    const add = (claim: LineClaim) => db.tables.line_claim_revisions!.push({ team_id: claim.teamId,
      claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim });
    add(pending);
    add({ ...pending, id: "namesake", reviewReasons: ["no_game_binding_evidence", "event_membership_unverified"] });
    add({ ...pending, id: "other-five", unit: { ...pending.unit!, players: [...pending.unit!.players].reverse() } });
    add({ ...pending, id: "other-capture", captureId: "different-capture" });
    add({ ...pending, id: "new-doubt", time: { ...bound.time, interpretedAt: "2026-10-02T00:59:00Z" } });
    const read = async () => (await readGameLines(db, { teamId: 14, gameId: fixtureGame.id, now: fixtureNow })).teams[0]!;
    const team = await read();
    expect(team.ppDefaults[0]!.selection?.claims.map(c => c.id)).toContain(bound.id);
    expect(team.history.map(c => c.id)).toContain(pending.id);
    expect(team.unresolved.map(c => c.claimId)).toEqual(expect.arrayContaining(["namesake", "other-five", "other-capture", "new-doubt"]));
    expect(team.unresolved.map(c => c.claimId)).not.toContain(pending.id);
    add({ ...bound, id: "conflicting-game", gameId: fixtureNext.id, binding: { ...bound.binding, scheduleIdentity: fixtureNext.scheduleIdentity } });
    expect((await read()).unresolved.map(c => c.claimId)).toContain(pending.id);
  });

  it("keeps replaced line-rush bindings in history, with only the current doubts in review", async () => {
    const db = serviceDatabase();
    const linked = fixtureClaim("rush", { version: "2026-11-25.16-line-date.2026-12-12.1:selector" });
    const pending = { ...linked, id: "prior", version: "2026-11-25.16:selector", gameId: null,
      binding: { ...linked.binding, status: "unresolved" as const }, reviewReasons: ["no_game_binding_evidence"] };
    const list = { ...pending, id: "goalie", version: linked.version, unit: fixtureUnit(["Bussi"], "goalie") };
    const identity = { ...pending, id: "namesake", reviewReasons: [...pending.reviewReasons, "event_membership_unverified"] };
    for (const claim of [pending, linked, list, identity, { ...pending, id: "different", text: "Different text" },
      { ...pending, id: "other", captureId: "another-capture" }]) {
      db.tables.line_claim_revisions!.push({ team_id: claim.teamId, claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim });
    }
    const team = (await readGameLines(db, { teamId: 14, gameId: fixtureGame.id, now: fixtureNow })).teams[0]!;
    expect(team.history.map(c => c.id)).toContain(pending.id);
    expect(team.unresolved.map(c => c.claimId)).toEqual(expect.arrayContaining(["goalie", "different", "namesake", "other"]));
    expect(team.unresolved.map(c => c.claimId)).not.toContain(pending.id);
  });
  it("resolves current readings before game filtering and keeps a withdrawn game binding in history", async () => {
    const db = serviceDatabase();
    const old = fixtureClaim("old-game", { kind: "iga", phase: "in_game", version: "2026-11-06.1:selector" });
    const newer = { ...old, id: "no-game", version: "2026-11-16.2:selector", gameId: null,
      binding: { ...old.binding, status: "unresolved" as const, evidence: ["game_not_established"] } };
    for (const claim of [old, newer]) db.tables.line_claim_revisions!.push({ team_id: 14, claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim });
    const team = (await readGameLines(db, { teamId: 14, gameId: fixtureGame.id, now: fixtureNow })).teams[0]!;
    expect(team.observations.map(claim => claim.id)).not.toContain(old.id);
    expect(team.history.map(claim => claim.id)).toEqual(expect.arrayContaining([old.id, newer.id]));
    expect(team.feed.find(item => item.claimIds.includes(old.id))?.binding).toMatchObject({ gameId: null, status: "unresolved" });
  });
  it.each(["GameDayLines", "GameDayGoalies", "GameDayNewsNHL", "CcCMiddleton", "DFOFantasy", "NHL_Rosters"])("removes relay %s from public author and fallback links, retaining internal lineage", async handle => {
    const db = serviceDatabase();
    const raw = db.tables.line_claim_revisions![0]!.payload;
    raw.author = handle; raw.sourceUrl = `https://x.com/${handle}/status/123`; raw.originalIdentity = raw.sourceUrl;
    raw.provenance = { relayTweetId: "123", originalTweetId: null, attributionStatus: "pending" };
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    const claim = response.teams[0]!.history.find(item => item.id === raw.id)!;
    expect(claim.author).toBe("Original source pending"); expect(claim.sourceUrl).toBeNull(); expect(claim.originalIdentity).toBeNull();
    expect(claim.provenance).toBeUndefined(); expect(raw.author).toBe(handle); expect(raw.provenance.relayTweetId).toBe("123");
  });
  it("defaults to live, keeps teams separated and never writes on GET", async () => {
    const db = serviceDatabase();
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.game?.id).toBe(fixtureGame.id); expect(response.teams).toHaveLength(1);
    expect(response.teams[0]!.entry?.status).toBe("frozen"); expect(response.teams[0]!.observations).toHaveLength(2);
    expect(response.teams[0]!.unresolved[0]!.reasons).toContain("missing_timezone");
    expect(db.writes).toHaveLength(0);
    const both = await readGameLines(db, { gameId: fixtureGame.id, now: fixtureNow });
    expect(both.teams.map((team) => team.teamId)).toEqual([14, 3]);
    // The other team has no recorded entry, even though this game has started.
    expect(both.teams[1]!.entry).toBeNull(); expect(both.entryView).toMatchObject({ mode: "entering", basis: "stored" });
    expect(both.teams[1]!.observations).toHaveLength(0);
  });
  it("selects next scheduled after final and labels previous-entry fallback and carried PP", async () => {
    const db = serviceDatabase(); db.tables.line_game_state_observations![0]!.payload.phase = "final";
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.game?.id).toBe(fixtureNext.id); expect(response.teams[0]!.fallback?.gameId).toBe(fixtureGame.id);
    expect(response.teams[0]!.ppDefaults.every((decision) => decision.selection?.designation === "carried")).toBe(true);
    expect(db.writes).toHaveLength(0);
  });
  it("keeps the team game selector usable after picking a historical game with PP carry disabled", async () => {
    vi.stubEnv("LINES_PP_CARRY_FORWARD_ENABLED", "false");
    const response = await readGameLines(serviceDatabase(), { teamId: 14, gameId: fixtureGame.id, now: fixtureNow });
    expect(response.game?.id).toBe(fixtureGame.id);
    expect(response.games.map(game => game.id)).toEqual(expect.arrayContaining([fixtureGame.id, fixtureNext.id]));
  });
  it("keeps the stored pregame report available when the freeze is missing, even with a known puck drop", async () => {
    const db = serviceDatabase();
    const expected = reconcileEntry({ game: { ...fixtureGame, phase: "pregame" }, teamId: 14, claims: [fixtureClaim()], previous: null, now: "2026-10-01T22:50:00Z" });
    expect(expected.status).toBe("expected");
    db.tables.line_entry_revisions = [{ entry_id: expected.id, team_id: 14, game_id: fixtureGame.id, revision: 1, payload: expected }];
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.teams[0]!.entry).toMatchObject({ status: "expected", cutoff: null, id: expected.id });
    expect(response.teams[0]!.entry!.units).toHaveLength(1);
    expect(response.entryView).toEqual({ mode: "unrecorded", frozenAt: null, basis: null });
    expect(db.writes).toHaveLength(0);
    expect(db.tables.line_entry_revisions).toHaveLength(1);
  });
  it("lists a post that reached us after the start, with its times, outside the lineup", async () => {
    const db = serviceDatabase(), late = fixtureClaim("late");
    late.time = { ...late.time, ingestedAt: "2026-10-01T23:07:00Z", interpretedAt: "2026-10-01T23:07:00Z" };
    db.tables.line_claim_revisions!.push({ claim_id: late.id, team_id: 14, game_id: fixtureGame.id, interpreted_at: late.time.interpretedAt, payload: late });
    const team = (await readGameLines(db, { teamId: 14, now: fixtureNow })).teams[0]!;
    expect(team.unresolved).toContainEqual({ claimId: "late", reasons: ["Retrieved after the start; not pregame evidence"] });
    expect(team.entry!.units.flatMap((unit) => unit.claims.map((claim) => claim.id))).not.toContain("late");
    expect(team.history.find((claim) => claim.id === "late")!.time).toMatchObject({ originalPublishedAt: "2026-10-01T22:34:00Z", ingestedAt: "2026-10-01T23:07:00Z" });
  });
  it("stays expected before LIVE", async () => {
    const db = serviceDatabase(); db.tables.line_entry_revisions = [];
    db.tables.line_game_state_observations![0]!.payload = { ...fixtureGame, phase: "pregame", actualStart: null };
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.entryView).toEqual({ mode: "expected", frozenAt: null, basis: null }); expect(response.teams[0]!.entry).toBeNull();
  });
  it("feeds one item per original with relays collapsed, and keeps practice out of the IGA rail", async () => {
    const db = serviceDatabase();
    const base = fixtureClaim("relay-pair", { kind: "iga", phase: "in_game", unit: null, text: "Second period: Point with Hagel", relationship: { kind: "continuity", playerIds: [2], evidence: { start: 0, end: 13, text: "Second period" } } });
    const ifttt = { ...base, id: "ifttt", captureId: "c-ifttt", originalIdentity: "https://x.com/GameDayLines/status/555", relayAccount: "gamedaylines", originalAuthor: "fixtureauthor",
      provenance: { relayTweetId: "555", originalTweetId: null, attributionStatus: "pending" as const } };
    const fx = { ...base, id: "fx", captureId: "c-fx", originalIdentity: "123", relayAccount: "gamedaylines", originalAuthor: "fixtureauthor", authorityTier: "unknown" as const,
      provenance: { relayTweetId: "555", originalTweetId: "123", attributionStatus: "resolved" as const }, time: { ...base.time, interpretedAt: "2026-10-01T22:38:00Z" } };
    const practice = fixtureClaim("practice-iga", { kind: "iga", phase: "in_game", context: "practice", unit: null, originalIdentity: "practice", relationship: { kind: "continuity", playerIds: [3], evidence: { start: 0, end: 5, text: "Light" } } });
    const fhfh = fixtureClaim("fhfh", { originalIdentity: "fhfh", originalAuthor: "fhfhockey", authorityTier: "aggregator" });
    const relayOnly = fixtureClaim("relay-only", { originalIdentity: "https://x.com/GameDayLines/status/777", originalAuthor: null, author: null, relayAccount: "gamedaylines", sourceUrl: "https://x.com/GameDayLines/status/777",
      provenance: { relayTweetId: "777", originalTweetId: null, attributionStatus: "pending" } });
    for (const claim of [ifttt, fx, practice, fhfh, relayOnly]) db.tables.line_claim_revisions!.push({ team_id: 14, claim_id: claim.id, interpreted_at: claim.time.interpretedAt, payload: claim });
    const team = (await readGameLines(db, { teamId: 14, now: fixtureNow })).teams[0]!;
    const pair = team.feed.filter((item) => item.claimIds.includes("fx"));
    expect(pair).toHaveLength(1);
    expect(pair[0]).toMatchObject({ id: "123", claimIds: ["fx", "ifttt"], originalAuthor: "fixtureauthor", sourceUrl: base.sourceUrl, relays: [] });
    expect(team.feed.find((item) => item.claimIds.includes("fhfh"))).toMatchObject({ originalAuthor: "fhfhockey", authorityTier: "aggregator" });
    expect(team.feed.find((item) => item.claimIds.includes("relay-only"))).toMatchObject({ originalAuthor: null, sourceUrl: null, authorityTier: "unknown" });
    expect(team.observations.some((claim) => claim.id === "practice-iga")).toBe(false);
    expect(team.observations.filter((claim) => ["fx", "ifttt"].includes(claim.id))).toHaveLength(1);
  });
  it("keeps relay tweet IDs out of the serialized game feed and history, including when the original is unknown", async () => {
    const db = serviceDatabase();
    const relayId = "2125735361032982800", pendingId = "2125736401173930418";
    const claim = fixtureClaim("attributed", { originalIdentity: "123", originalAuthor: "fixtureauthor", relayAccount: "GameDayLines",
      provenance: { originalTweetId: "123", relayTweetId: relayId, attributionStatus: "resolved" },
      publicationEvidence: [`fxtwitter:carrier_status:${relayId}`, "fxtwitter:quoted_status:123"],
      decisionEvidence: { ...fixtureDecisionEvidence("explicit matchup"), sourceReferences: [`source:${relayId}`, "game_span"] } });
    const pending = fixtureClaim("unattributed", { sourceUrl: null, originalIdentity: null, originalAuthor: null, author: null,
      relayAccount: "GameDayLines", provenance: { originalTweetId: null, relayTweetId: pendingId, attributionStatus: "pending" } });
    for (const row of [claim, pending]) db.tables.line_claim_revisions!.push({ team_id: 14, claim_id: row.id, interpreted_at: row.time.interpretedAt, payload: row });
    const result = await readGameLines(db, { teamId: 14, gameId: fixtureGame.id, now: fixtureNow });
    const json = JSON.stringify(result);
    for (const id of [relayId, pendingId]) expect(json).not.toContain(id);
    const team = result.teams[0]!;
    expect(team.feed.find(item => item.claimIds.includes(claim.id))).toMatchObject({ id: "123", originalAuthor: "fixtureauthor", sourceUrl: claim.sourceUrl, relays: [] });
    expect(team.feed.find(item => item.claimIds.includes(pending.id))).toMatchObject({ id: expect.stringMatching(/^[a-f0-9]{64}$/), sourceUrl: null, originalAuthor: null });
    expect(team.history.find(item => item.id === claim.id)?.time).toMatchObject({ originalPublishedAt: claim.time.originalPublishedAt, ingestedAt: claim.time.ingestedAt });
    expect(claim.provenance?.relayTweetId).toBe(relayId);
    expect(claim.decisionEvidence?.sourceReferences).toContain(`source:${relayId}`);
  });
  it.each([
    ["relay-only", { originalAuthor: null, author: null, originalIdentity: "https://x.com/GameDayLines/status/777", sourceUrl: "https://x.com/GameDayLines/status/777",
      provenance: { relayTweetId: "777", originalTweetId: null, attributionStatus: "pending" as const } }],
    ["relay-quoting", { originalAuthor: "fixtureauthor", author: "fixtureauthor", originalIdentity: "800", sourceUrl: "https://x.com/fixtureauthor/status/800",
      provenance: { relayTweetId: "777", originalTweetId: "800", attributionStatus: "resolved" as const } }],
  ])("no relay handle appears anywhere in the public JSON (%s)", async (_name, fields) => {
    const db = serviceDatabase();
    const text = "RT @GameDayLines: Lightning warmup lines: Mikheyev-Point-Kucherv via @DFOFantasy and DFO_Fantasy https://x.com/CcCMiddleton/status/9";
    const relay = fixtureClaim("relay", { ...fields, text, relayAccount: "gamedaylines", reviewReasons: ["extraction:missing_player:GameDayGoalies"],
      decisionEvidence: { producerVersion: "t", decisionId: "d", sourceReferences: ["source:https://x.com/NHL_Rosters/status/5"], binding: [], phase: [] },
      publicationEvidence: ["relay:GameDayNewsNHL"] });
    const entry = db.tables.line_entry_revisions![0]!.payload;
    entry.units[0].claims.push(relay); entry.evidenceClaims = [...entry.evidenceClaims ?? [], relay];
    db.tables.line_claim_revisions!.push({ team_id: 14, claim_id: relay.id, interpreted_at: relay.time.interpretedAt, payload: relay });
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.teams[0]!.feed.some((item) => item.claimIds.includes("relay"))).toBe(true);
    const json = JSON.stringify(response).toLowerCase();
    for (const handle of RELAY_ACCOUNTS) expect(json).not.toContain(handle);
    expect(response.teams[0]!.history.find((claim) => claim.id === "relay")!.text).toMatch(/^Lightning warmup lines/);
  });
  it("answers no-scope reads with the empty contract instead of guessing a game", async () => {
    const db = serviceDatabase();
    expect((await readGameLines(db, { now: fixtureNow })).status).toBe("no_game"); expect(db.from).not.toHaveBeenCalled();
  });
  it("scope mismatch cannot return the other team's lineup", async () => {
    expect((await readGameLines(serviceDatabase(), { teamId: 99, gameId: fixtureGame.id, now: fixtureNow })).game).toBeNull();
  });
  it("separate controls disable serving and observation history independently", async () => {
    const db = serviceDatabase(); vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "false");
    expect((await readGameLines(db, { teamId: 14, now: fixtureNow })).status).toBe("disabled"); expect(db.from).not.toHaveBeenCalled();
    vi.stubEnv("LINES_ENTRY_SERVING_ENABLED", "true"); vi.stubEnv("LINES_OBSERVATIONS_ENABLED", "false");
    const response = await readGameLines(db, { teamId: 14, now: fixtureNow });
    expect(response.teams[0]!.observations).toHaveLength(0); expect(response.teams[0]!.history).toHaveLength(0); expect(response.teams[0]!.entry).not.toBeNull();
  });
});

it("withholds a legacy carrier's borrowed byline in history and the grouped feed", () => {
  const originalTweetId = "2119136747439481176", relayTweetId = "2119145714580341242";
  const link = `https://x.com/JG_PxP/status/${originalTweetId}`;
  const carrier = fixtureClaim("carrier", { originalIdentity: originalTweetId, sourceUrl: null, author: "jg_pxp", originalAuthor: "jg_pxp",
    authorityTier: "beat", relayAccount: "gamedaylines", text: `PIT: Rakell-Crosby-Malkin ${link}`, publicationEvidence: [],
    time: { ...fixtureClaim().time, originalPublishedAt: null }, provenance: { originalTweetId, relayTweetId, attributionStatus: "resolved" } });
  const reporter = fixtureClaim("original", { originalIdentity: originalTweetId, sourceUrl: link, author: "jg_pxp", originalAuthor: "jg_pxp",
    authorityTier: "beat", text: "Trevor van Riemsdyk is on the ice.", provenance: { originalTweetId, relayTweetId:null, attributionStatus:"resolved" } });
  expect(publicClaim(carrier)).toMatchObject({originalAuthor:null,author:"Original source pending",authorityTier:"unknown",sourceUrl:null});
  const items = buildSourceFeed([reporter,carrier],fixtureGame,fixtureNow);
  expect(items).toHaveLength(2);
  expect(items.find(i=>i.claimIds.includes(carrier.id))).toMatchObject({originalAuthor:null,authorityTier:"unknown",sourceUrl:null});
  expect(items.find(i=>i.claimIds.includes(reporter.id))).toMatchObject({originalAuthor:"jg_pxp",sourceUrl:link});
  expect(buildSourceFeed([{ ...carrier, authorityTier: "excluded" }], fixtureGame, fixtureNow)).toEqual([]);
});

it("shows a unit number from a stored PP claim only when the source assigned it", () => {
  const unit = fixtureUnit(["A", "B", "C", "D", "E"], "pp", 1);
  for (const explicitNumber of [false, true]) {
    const claim = fixtureClaim("power-play", { unit: { ...unit, explicitNumber } });
    expect(publicClaim(claim).unit).toMatchObject({ number: explicitNumber ? 1 : null, players: unit.players });
    expect(claim.unit?.number).toBe(1);
  }
});

it("shows the original publication time and keeps relay clocks private across quote revisions", () => {
  const time = fixtureClaim().time;
  const original = "2026-11-13T00:13:38.000Z", relay = "2026-11-13T00:14:47.000Z";
  const old = fixtureClaim("old", { relayAccount: "gamedaylines", version: "2026-11-23.10",
    provenance: { originalTweetId: "2121033710149521799", relayTweetId: "2121034003314810881", attributionStatus: "resolved" },
    time: { ...time, originalPublishedAt: null, relayPublishedAt: original }, reviewReasons: ["quoted_publication_time_unresolved"] });
  const fresh = { ...old, id: "fresh", version: "2026-11-23.11", reviewReasons: [],
    time: { ...time, originalPublishedAt: original, relayPublishedAt: relay } };
  expect(publicClaim(old).time.relayPublishedAt).toBeNull();
  expect(publicClaim(fresh).time.relayPublishedAt).toBeNull();
  for (const claims of [[old, fresh], [fresh, old]]) {
    const [item] = buildSourceFeed(claims, fixtureGame, fixtureNow);
    expect(item).toMatchObject({ publishedAt: original, relays: [] });
  }
});

describe("latestLineGameStates schedule match", () => {
  const stored = { ...fixtureGame, scheduledStart: "2026-10-01T23:00:00Z", phase: "final" as const };
  const read = (scheduledStart: string | null) => latestLineGameStates(lineTestDatabase({ line_game_state_observations: [{ game_id: fixtureGame.id, state_id: "s", observed_at: fixtureNow, payload: stored }] }),
    [{ ...fixtureGame, scheduledStart, phase: "unknown" }]).then(([game]) => game!.phase);
  it("merges stored state when the schedule start is the same instant written as +00:00", async () => {
    expect(await read("2026-10-01T23:00:00+00:00")).toBe("final");
    expect(await read("2026-10-01T23:00:00Z")).toBe("final");
  });
  it("does not merge after a reschedule or with an unreadable start", async () => {
    expect(await read("2026-10-02T23:00:00+00:00")).toBe("unknown");
    expect(await read("not-a-time")).toBe("unknown");
  });
});
