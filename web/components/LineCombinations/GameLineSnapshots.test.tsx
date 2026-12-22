import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GameLineSnapshots, { mergeFrozenEntries } from "./GameLineSnapshots";
import ProjectedLineups from "./ProjectedLineups";
import { formatTime } from "./reviewReasonCopy";
import { fixtureClaim, fixtureGame, fixtureNext, fixtureNow, fixturePP, fixtureResponse, fixtureUnit } from "lib/lines/testFixtures";
import { reconcileEntry, reconcilePP } from "lib/lines/reconcile";
import type { GameLinesResponse, PPDecision } from "lib/lines/types";
import { curtisBound, game0356, game0397, rawal } from "lib/lines/testPpFixtures";

vi.mock("next/script", () => ({ default: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const expected = (data: GameLinesResponse) => {
  data.entryView = { mode: "expected", frozenAt: null, basis: null };
  for (const team of data.teams) if (team.entry) team.entry = { ...team.entry, status: "expected", cutoff: null, frozenState: null };
  return data;
};
const entryPanel = (name = "TBL · Lineup entering the game") => screen.getByRole("region", { name });
const updatesPanel = () => screen.getByRole("tabpanel", { name: /^In-game updates/ });
function stubNarrow(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
}

describe("game Lines presentation", () => {
  it("shows in-game units in printed order when the source spans belong to one reading", () => {
    const data = fixtureResponse();
    const text = "Third line: Three\nFirst line: One";
    const make = (id: string, name: string, number: number) => {
      const unit = fixtureUnit([name], "es_forward", number);
      const start = text.indexOf(name);
      unit.evidence = [{ start, end: start + name.length, text: name }];
      return fixtureClaim(id, { captureId: "one-capture", kind: "iga", phase: "in_game", text, unit });
    };
    const first = make("one", "One", 1), third = make("three", "Three", 3);
    data.teams[0]!.observations = [first, third];
    const { rerender } = render(<GameLineSnapshots data={data} />);
    const labels = () => within(updatesPanel()).getAllByRole("group", { name: /^In-game change/ }).map(node => node.getAttribute("aria-label"));
    expect(labels()).toEqual(["In-game change · Line 3", "In-game change · Line 1"]);
    const changed = { ...third, version: "later-edition" };
    const withRows = (other: typeof third) => ({ ...data, teams: [{ ...data.teams[0]!, observations: [first, other] }] });
    rerender(<GameLineSnapshots data={withRows(changed)} />);
    expect(labels()).toEqual(["In-game change · Line 1", "In-game change · Line 3"]);
    rerender(<GameLineSnapshots data={withRows({ ...third, unit: { ...third.unit!, evidence: [] } })} />);
    expect(labels()).toEqual(["In-game change · Line 1", "In-game change · Line 3"]);
  });

  describe("a line or pair that could not be read", () => {
    const lineup = (unreadUnits: NonNullable<ReturnType<typeof fixtureClaim>["unreadUnits"]>, units = [fixtureUnit(["Two", "B", "C"], "es_forward", 2), fixtureUnit(["Three", "E", "F"], "es_forward", 3), fixtureUnit(["Pair", "H"], "es_defense", 2)]) => {
      const data = fixtureResponse(0);
      const claims = units.map((unit, index) => fixtureClaim(`row${index}`, { captureId: "one", originalIdentity: "one", unit, unreadUnits }));
      data.teams[0]!.entry = reconcileEntry({ game: fixtureGame, teamId: 14, claims, previous: null, now: fixtureNow });
      data.teams[0]!.entryRevisions = [data.teams[0]!.entry];
      return data;
    };
    const rows = (title: string) => within(within(entryPanel()).getByRole("group", { name: title })).getAllByRole("listitem").map((node) => node.textContent!);
    it("is named in its own place", () => {
      render(<GameLineSnapshots data={lineup([{ situation: "es_forward", number: 1 }, { situation: "es_forward", number: 4 }, { situation: "es_defense", number: 1 }])} />);
      expect(rows("Forwards")).toEqual(["Line 1 couldn't be read", expect.stringContaining("Two"), expect.stringContaining("Three"), "Line 4 couldn't be read"]);
      expect(rows("Defense")).toEqual(["Pair 1 couldn't be read", expect.stringContaining("Pair")]);
    });
    it("is named even when no row of its group was read", () => {
      render(<GameLineSnapshots data={lineup([{ situation: "es_defense", number: 1 }], [fixtureUnit(["Two", "B", "C"], "es_forward", 2)])} />);
      expect(rows("Defense")).toEqual(["Pair 1 couldn't be read"]);
    });
    it("is not named when another report supplies the line", () => {
      const data = lineup([{ situation: "es_forward", number: 2 }]);
      render(<GameLineSnapshots data={data} />);
      expect(entryPanel().textContent).not.toContain("couldn't be read");
    });
    it("says another row could not be read when its place is unknown", () => {
      render(<GameLineSnapshots data={lineup([{ situation: "es_defense", number: null }])} />);
      expect(rows("Defense")).toEqual([expect.stringContaining("Pair"), "Another row couldn't be read"]);
    });
    it("is named in the previous game's lineup too", () => {
      const data = lineup([{ situation: "es_forward", number: 1 }]);
      const team = data.teams[0]!;
      data.teams = [{ ...team, entry: null, entryRevisions: [], fallback: { gameId: fixtureGame.id, date: fixtureGame.date, entry: team.entry! } }];
      render(<GameLineSnapshots data={data} />);
      expect(screen.getByRole("group", { name: /^Previous game's lineup/ }).textContent).toContain("Line 1 couldn't be read");
    });
  });

  it("shows dated goalie reporting outside the original lineup, with a later withdrawal first", () => {
    const data = fixtureResponse(0);
    const older = { key: "original", text: "Allen starts tonight.", starter: { status: "confirmed" as const, playerId: 1, playerName: "Allen" },
      author: "TestReporter", originalUrl: "https://x.com/TestReporter/status/123", postedAt: "2026-10-01T19:00:00Z", receivedAt: "2026-10-01T19:02:00Z" };
    data.teams[0]!.goalieReports = [{ ...older, key: "update", text: "Allen will not start tonight.", starter: null,
      originalUrl: "https://x.com/TestReporter/status/124", postedAt: "2026-10-01T21:00:00Z", receivedAt: "2026-10-01T21:03:00Z" }, older];
    render(<GameLineSnapshots data={data} />);
    const reports = within(screen.getByRole("region", { name: "TBL goalie reports" }));
    const latest = reports.getByText("Allen will not start tonight.").closest("article")!;
    expect(within(latest).getByRole("link", { name: "@TestReporter" }).getAttribute("href")).toBe(data.teams[0]!.goalieReports[0]!.originalUrl);
    expect([...latest.querySelectorAll("time")].map(time => time.dateTime)).toEqual(["2026-10-01T21:00:00Z", "2026-10-01T21:03:00Z"]);
    expect(reports.getByText("Allen · reported confirmed starter").closest("details")?.open).toBe(false);
    expect(entryPanel().textContent).not.toContain("Allen");
    expect(updatesPanel().textContent).not.toContain("Allen");
  });
  it("never calls a report pregame when it reached us after the start, and shows both times", () => {
    const start = Date.parse(fixtureGame.actualStart ?? fixtureGame.scheduledStart!), at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    const report = (id: string, received: number, more = {}) => { const base = fixtureClaim(id); return { ...base, time: { ...base.time, originalPublishedAt: at(-10), effectiveAt: at(-10), ingestedAt: at(received), interpretedAt: at(received + 1) }, ...more }; };
    const unbound = { gameId: null, binding: { status: "unresolved" as const, evidence: ["no_game_binding_evidence"], resolverVersion: "fixture:1", scheduleIdentity: null } };
    const data = fixtureResponse(0);
    data.teams[0]!.observations = [report("in-time", -8), report("late", 4), report("late-unmatched", 4, unbound), report("at-start", 0)] as never;
    render(<GameLineSnapshots data={data} />);
    const row = (index: number) => within(updatesPanel()).getAllByRole("group", { name: /^Lineup report/ })[index]!.closest("li")!.textContent!;
    const shown = [0, 1, 2, 3].map(row);
    expect(shown.filter((text) => text.includes("Before the game"))).toHaveLength(1);
    expect(shown.filter((text) => text.includes("Reached us after the start time"))).toHaveLength(3);
    for (const text of shown) expect(text).toContain("Received");
  });
  it("shows applicability, phase and plain-language review separately for mixed IGA and PP claims in one capture", () => {
    const data = fixtureResponse(0);
    const iga = fixtureClaim("iga", { kind: "iga", phase: "in_game", unit: null, text: "Mixed source evidence" });
    const pp = fixturePP(1, { captureId: iga.captureId, phase: "in_game", identityStatus: "unresolved", reviewReasons: ["event_membership_unverified"], text: iga.text });
    data.teams[0]!.observations = [iga, pp]; data.teams[0]!.history = [iga, pp];
    render(<GameLineSnapshots data={data} />);
    const rail = updatesPanel();
    const igaRow = within(rail).getByRole("group", { name: "In-game change · Line note" });
    const ppRow = within(rail).getByRole("group", { name: "Power play · PP 1" });
    expect(within(igaRow).getByText("Observed in game")).toBeTruthy();
    expect(within(ppRow).queryByText("Observed in game")).toBeNull();
    expect(within(ppRow).getByText("We haven't checked these players against the game roster yet.")).toBeTruthy();
    expect(within(ppRow).queryByText(/event_membership_unverified/)).toBeNull();
    expect(within(ppRow).getByText("During the game · This game · Reported")).toBeTruthy();
    expect(within(rail).getAllByText("Mixed source evidence")).toHaveLength(1);
  });
  it("shows the entering-game heading, grouped entry units, supported IGA prose, source and separate PP groups", () => {
    const data = fixtureResponse();
    render(<GameLineSnapshots data={data} />);
    const main = entryPanel();
    expect(within(main).getByText((_, node) => node?.tagName === "P" && node.textContent === `Set at puck drop · ${formatTime(data.entryView.frozenAt!)}`)).toBeTruthy();
    expect(within(main).getByRole("heading", { level: 3, name: "Forwards" })).toBeTruthy();
    expect(within(main).getByRole("heading", { level: 3, name: "Power play 1" })).toBeTruthy();
    expect(within(main).getByText("Mikheyev — Point — Kucherov")).toBeTruthy();
    expect(within(main).queryByText(/Holmberg\/Point\/Guentzel together/)).toBeNull();
    expect(screen.getByText(/Holmberg\/Point\/Guentzel together/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "@fixtureauthor" }).length).toBeGreaterThan(0);
    expect(within(main).getByText("No PP2 report yet.")).toBeTruthy();
  });
  it("names a source shared by every row once per group", () => {
    const data = fixtureResponse(0); const entry = data.teams[0]!.entry!;
    data.teams[0]!.entry = { ...entry, units: [entry.units[0]!, { ...entry.units[0]!, unit: fixtureUnit(["Hagel", "Cirelli", "Guentzel"], "es_forward", 2) }] };
    render(<GameLineSnapshots data={data} />);
    const forwards = screen.getByRole("group", { name: "Forwards" });
    expect(within(forwards).getAllByRole("link", { name: "@fixtureauthor" })).toHaveLength(1);
    expect(within(forwards).getByText(/^Source:/)).toBeTruthy();
  });
  it("never shows a relay account as the source and links to the quoted original", () => {
    const data = fixtureResponse(0); const entry = data.teams[0]!.entry!;
    const relayed = fixtureClaim("relayed", { author: "GameDayLines", originalAuthor: "TBLightning", sourceUrl: "https://x.com/GameDayLines/status/1",
      provenance: { relayTweetId: "1", originalTweetId: "42", attributionStatus: "resolved" } });
    const unattributed = fixtureClaim("unattributed", { author: "CcCMiddleton", originalAuthor: "CcCMiddleton", sourceUrl: "https://x.com/CcCMiddleton/status/2" });
    data.teams[0]!.entry = { ...entry, units: [{ ...entry.units[0]!, claims: [relayed] }, { ...entry.units[0]!, unit: fixtureUnit(["Hedman", "Cernak"], "es_defense", 1), claims: [unattributed] }] };
    data.teams[0]!.ppDefaults = [];
    render(<GameLineSnapshots data={data} />);
    const main = entryPanel();
    expect(within(main).getByRole("link", { name: "@TBLightning" }).getAttribute("href")).toBe("https://x.com/TBLightning/status/42");
    expect(within(main).getByText("Original source not identified")).toBeTruthy();
    expect(within(main).queryByText(/GameDayLines|CcCMiddleton/i)).toBeNull();
    expect(main.querySelector('a[href*="GameDayLines"], a[href*="CcCMiddleton"]')).toBeNull();
  });
  it("wraps unit names only between players", () => {
    const data = fixtureResponse(0); const entry = data.teams[0]!.entry!;
    data.teams[0]!.entry = { ...entry, units: [{ ...entry.units[0]!, unit: fixtureUnit(["Jake Guentzel", "Anthony Cirelli"]) }] };
    render(<GameLineSnapshots data={data} />);
    expect(within(entryPanel()).getByText("Jake Guentzel — Anthony Cirelli").textContent).toBe("Jake\u00a0Guentzel\u00a0— Anthony\u00a0Cirelli");
  });
  it("labels lineup groups without adding landmarks", () => {
    render(<GameLineSnapshots data={fixtureResponse(0)} />);
    expect(screen.queryByRole("region", { name: "Forwards" })).toBeNull();
    expect(screen.getByRole("group", { name: "Forwards" })).toBeTruthy();
  });
  it("lists each PP unit once even when the entry also carries it", () => {
    const data = fixtureResponse(0);
    const ppUnit = fixtureUnit(["Carlson", "Point", "Kucherov", "Guentzel", "Hagel"], "pp", 1);
    data.teams[0]!.entry = { ...data.teams[0]!.entry!, units: [...data.teams[0]!.entry!.units, { unit: ppUnit, claims: [fixturePP(1)], designation: "reported", originGameId: null }] };
    render(<GameLineSnapshots data={data} />);
    expect(within(entryPanel()).getAllByText("Carlson — Point — Kucherov — Guentzel — Hagel")).toHaveLength(1);
  });
  it("labels confirmed, practice and derived units, and an ended carry with its reason", () => {
    const data = fixtureResponse(0);
    const team = data.teams[0]!;
    team.entry = { ...team.entry!, units: [
      { ...team.entry!.units[0]!, designation: "confirmed" },
      { unit: fixtureUnit(["Hedman", "Raddysh"], "es_defense", 1), claims: [fixtureClaim("practice", { context: "practice", originalAuthor: "beatwriter" })], designation: "projected", originGameId: null },
    ] };
    const base = fixturePP(2, { id: "base" }); const swap = fixturePP(2, { id: "swap", author: "swapper" });
    const derived: PPDecision = { ...team.ppDefaults[0]!, unitNumber: 2, selection: { unit: base.unit!, claims: [base, swap], designation: "projected", originGameId: null },
      derivation: { baseClaimIds: ["base"], swapClaimIds: ["swap"], playersIn: [1], playersOut: [2] } };
    const ended: PPDecision = { ...team.ppDefaults[0]!, selection: null, endReason: { kind: "stale", gamesElapsed: 3, detail: "internal detail" } };
    team.ppDefaults = [ended, derived];
    render(<GameLineSnapshots data={data} />);
    const main = entryPanel();
    expect(within(main).getByText("Confirmed")).toBeTruthy();
    expect(within(main).getByText("Practice report, not game-confirmed")).toBeTruthy();
    expect(within(main).getByRole("link", { name: "@beatwriter" })).toBeTruthy();
    expect(within(main).getByText("Derived from PP swap")).toBeTruthy();
    expect(within(main).getByText(/Base unit:/)).toBeTruthy();
    expect(within(main).getByText(/Swap:/)).toBeTruthy();
    expect(within(main).getByText("Carried PP1 ended: not reaffirmed in 3 team games.")).toBeTruthy();
    expect(within(main).queryByText(/internal detail/)).toBeNull();
  });
  it("keeps entry and in-game publication times distinct from relay and ingestion times", () => {
    const data = fixtureResponse(0);
    const warmup = fixtureClaim();
    const observation = fixtureClaim("late-arrival", {
      kind: "iga", phase: "in_game", unit: null, text: "A later in-game change",
      time: { ...warmup.time, originalPublishedAt: "2026-10-01T23:20:00Z", relayPublishedAt: "2026-10-01T23:40:00Z", ingestedAt: "2026-10-01T23:45:00Z", interpretedAt: "2026-10-01T23:46:00Z", effectiveAt: "2026-10-01T23:20:00Z" },
    });
    data.teams[0]!.observations = [observation];
    data.teams[0]!.history = [warmup, observation];
    data.teams[0]!.ppDefaults = [];
    render(<GameLineSnapshots data={expected(data)} />);
    const entry = entryPanel("TBL · Expected game-entry lineup");
    const rail = updatesPanel();
    expect(Array.from(entry.querySelectorAll("time")).map((time) => time.getAttribute("datetime"))).toEqual([warmup.time.originalPublishedAt]);
    expect(Array.from(rail.querySelectorAll("time")).map((time) => time.getAttribute("datetime"))).toEqual([observation.time.originalPublishedAt]);
    expect(within(rail).getByText("Received " + formatTime(observation.time.ingestedAt))).toBeTruthy();
    expect(within(entry).queryByText(observation.text)).toBeNull();
    expect(within(rail).getByText(observation.text)).toBeTruthy();
  });
  it("does not substitute known relay or arrival times for unresolved publication time", () => {
    const data = expected(fixtureResponse(0));
    const warmup = fixtureClaim();
    const time = { ...warmup.time, originalPublishedAt: null, effectiveAt: null, rawDisplay: "6:34 PM", timezone: null, precision: "display" as const };
    data.teams[0]!.entry!.units[0]!.claims = [{ ...warmup, time }];
    data.teams[0]!.observations = [fixtureClaim("unknown-time", { kind: "iga", phase: "unknown", unit: null, time })];
    data.teams[0]!.ppDefaults = [];
    render(<GameLineSnapshots data={data} />);
    const entry = entryPanel("TBL · Expected game-entry lineup");
    const rail = updatesPanel();
    expect(within(entry).getByText("6:34 PM · time zone unknown")).toBeTruthy();
    expect(within(rail).getByText("6:34 PM · time zone unknown")).toBeTruthy();
    expect(entry.querySelector("time")).toBeNull();
    expect(rail.querySelector("time")).toBeNull();
    expect(within(rail).getByText("Received " + formatTime(time.ingestedAt))).toBeTruthy();
  });
  it("replaces a carried PP default with a projected report for the selected next game", () => {
    const data = expected(fixtureResponse(0));
    const priorBase = fixturePP(1);
    const prior = { ...priorBase, time: { ...priorBase.time, relayPublishedAt: "2026-10-01T23:34:00Z", ingestedAt: "2026-10-01T23:35:00Z", interpretedAt: "2026-10-01T23:36:00Z" } };
    const unit = fixtureUnit(["New A", "New B", "New C", "New D", "New E"], "pp", 1);
    unit.players = unit.players.map((player, index) => ({ ...player, playerId: 201 + index }));
    const replacement = fixturePP(1, {
      id: "next-game-projection", captureId: "capture:next-game-projection", originalIdentity: "original:next-game-projection",
      gameId: fixtureNext.id, phase: "pregame", certainty: "projected", unit,
      binding: { ...prior.binding, scheduleIdentity: fixtureNext.scheduleIdentity },
      time: { ...prior.time, originalPublishedAt: "2026-10-03T22:00:00Z", relayPublishedAt: "2026-10-03T22:01:00Z", ingestedAt: "2026-10-03T22:02:00Z", interpretedAt: "2026-10-03T22:03:00Z", effectiveAt: "2026-10-03T22:00:00Z" },
    });
    data.game = fixtureNext;
    data.teams[0]!.entry = null;
    const carried = reconcilePP({ game: fixtureNext, games: data.games, teamId: 14, claims: [prior], now: fixtureNow, carryForward: true });
    data.teams[0]!.ppDefaults = carried;
    const view = render(<GameLineSnapshots data={data} />);
    expect(screen.getByText("Carried forward from Oct 1 · TBL at NYR")).toBeTruthy();
    data.teams[0]!.ppDefaults = reconcilePP({ game: fixtureNext, games: data.games, teamId: 14, claims: [prior, replacement], previous: carried, now: "2026-10-03T22:30:00Z", carryForward: true });
    view.rerender(<GameLineSnapshots data={data} />);
    const entry = entryPanel("TBL · Expected game-entry lineup");
    expect(within(entry).getByText("New A — New B — New C — New D — New E")).toBeTruthy();
    expect(within(entry).getByText("Projected")).toBeTruthy();
    expect(within(entry).queryByText(/^Carried forward from/)).toBeNull();
    expect(within(entry).queryByText("Confirmed")).toBeNull();
    expect(entry.querySelector("time")?.getAttribute("datetime")).toBe(replacement.time.originalPublishedAt);
    expect(within(entry).getByText("No game-entry lineup has been reported yet.")).toBeTruthy();
    expect(data.teams[0]!.ppDefaults[0]!.replacesId).toBe(carried[0]!.id);
  });
  it("renders every report with no paging limit, behind accessible tabs", () => {
    const data = fixtureResponse(10);
    data.teams[0]!.feed = [{ id: "feed-1", originalIdentity: "o", originalAuthor: "CcCMiddleton", authorityTier: "aggregator", relays: [], text: "Raw line post", publishedAt: fixtureNow, ingestedAt: fixtureNow,
      binding: { status: "bound", gameId: fixtureGame.id, evidence: [] }, context: "game", claimIds: [], sourceUrl: null }];
    render(<GameLineSnapshots data={data} />);
    expect(within(updatesPanel()).getAllByText(/Holmberg\/Point\/Guentzel together/)).toHaveLength(10);
    expect(screen.queryByRole("button", { name: /Show earlier/ })).toBeNull();
    const updates = screen.getByRole("tab", { name: "In-game updates (10)" });
    const feed = screen.getByRole("tab", { name: "Source feed (1)" });
    expect(updates.getAttribute("aria-selected")).toBe("true");
    expect(feed.getAttribute("tabindex")).toBe("-1");
    fireEvent.keyDown(updates, { key: "ArrowRight" });
    expect(feed.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(feed);
    const panel = screen.getByRole("tabpanel", { name: "Source feed (1)" });
    expect(within(panel).getByText("Raw line post")).toBeTruthy();
    expect(document.getElementById(updates.getAttribute("aria-controls")!)?.hidden).toBe(true);
  });
  it("on phones shows the entry first and both sidebar sections collapsed", async () => {
    stubNarrow(true);
    render(<GameLineSnapshots data={fixtureResponse(2)} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("tablist")).toBeNull();
    const toggle = screen.getByRole("button", { name: "In-game updates (2)" });
    const feed = screen.getByRole("button", { name: "Source feed (0)" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(feed.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.hidden).toBe(false);
    const entry = entryPanel();
    expect(entry.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("shows the received time only when it differs from the post time", () => {
    const data = fixtureResponse(0); const base = fixtureClaim();
    data.teams[0]!.observations = [fixtureClaim("same-minute", { kind: "iga", phase: "in_game", unit: null,
      time: { ...base.time, originalPublishedAt: "2026-10-01T23:20:00Z", ingestedAt: "2026-10-01T23:20:30Z" } })];
    render(<GameLineSnapshots data={data} />);
    expect(within(updatesPanel()).queryByText(/^Received/)).toBeNull();
  });
  it("names another game only when a claim is bound to a game other than the selected one", () => {
    const data = fixtureResponse(0);
    data.teams[0]!.observations = [fixtureClaim("other-game", { kind: "iga", phase: "pregame", unit: null, gameId: fixtureNext.id })];
    render(<GameLineSnapshots data={data} />);
    expect(within(updatesPanel()).getByText("Before the game · Applies to Oct 3 · TBL at NYR · Reported")).toBeTruthy();
  });
  it("marks partial units and keeps unassigned numbers unassigned", () => {
    const data = fixtureResponse(0);
    const partial = { ...fixtureUnit(["Hagel", "Cirelli"], "es_forward", null), complete: false };
    data.teams[0]!.observations = [fixtureClaim("partial", { kind: "iga", phase: "in_game", unit: partial })];
    render(<GameLineSnapshots data={data} />);
    const row = within(updatesPanel()).getByRole("group", { name: "In-game change · Line, unassigned" });
    expect(within(row).getByText("Partial")).toBeTruthy();
  });
  it("keeps both game-route teams distinct", () => {
    const data = fixtureResponse();
    const other = { ...data.teams[0]!, teamId: 3, abbreviation: "NYR", entry: null, entryRevisions: [], observations: [], history: [], feed: [] };
    data.teams.push(other);
    render(<GameLineSnapshots data={data} />);
    expect(within(entryPanel("NYR · Pregame reports")).queryByText("Mikheyev — Point — Kucherov")).toBeNull();
    expect(screen.getByRole("region", { name: "TBL updates and sources" })).not.toBe(screen.getByRole("region", { name: "NYR updates and sources" }));
  });
  it("labels carried PP origin for each unit", () => {
    const data = expected(fixtureResponse()); data.game = fixtureNext;
    data.teams[0]!.entry = null;
    data.teams[0]!.ppDefaults = reconcilePP({ game: fixtureNext, games: data.games, teamId: 14, claims: [fixturePP(1), fixturePP(2)], now: fixtureNow, carryForward: true });
    render(<GameLineSnapshots data={data} />);
    expect(screen.getAllByText("Carried forward from Oct 1 · TBL at NYR")).toHaveLength(2);
    expect(screen.getByText(/Carried units come from an earlier game/)).toBeTruthy();
  });
  it("shows a previous-game fallback and never confirms goalie order", () => {
    const data = expected(fixtureResponse()); const previous = data.teams[0]!.entry!;
    data.game = fixtureNext; data.teams[0]!.entry = null;
    data.teams[0]!.fallback = { gameId: fixtureGame.id, date: fixtureGame.date, entry: { ...previous, units: [{ ...previous.units[0]!, unit: fixtureUnit(["Vasilevskiy", "Hildeby"], "goalie") }] } };
    render(<GameLineSnapshots data={data} />);
    expect(screen.getByRole("heading", { name: /Previous game's lineup/ })).toBeTruthy();
    expect(screen.getByText("Starter not confirmed")).toBeTruthy();
  });
  it("says a confirmed goalie list confirms the tandem, not the starter", () => {
    const data = fixtureResponse(0); const entry = data.teams[0]!.entry!;
    data.teams[0]!.entry = { ...entry, units: [{ ...entry.units[0]!, unit: fixtureUnit(["Vasilevskiy", "Johansson"], "goalie"), designation: "confirmed" }] };
    render(<GameLineSnapshots data={data} />);
    const goalies = screen.getByRole("group", { name: "Goalies" });
    expect(within(goalies).getByText("Tandem confirmed")).toBeTruthy();
    expect(within(goalies).getByText("Starter not confirmed")).toBeTruthy();
    expect(within(goalies).queryByText("Confirmed")).toBeNull();
  });
  it("retains frozen entry if refresh lacks a correction chain, accepts a valid correction and keeps revision reasons", () => {
    const previous = fixtureResponse(); const incoming = fixtureResponse();
    incoming.teams[0]!.entry = { ...incoming.teams[0]!.entry!, id: "unexpected", units: [] };
    const retained = mergeFrozenEntries(previous, incoming);
    expect(retained.teams[0]!.entry!.id).toBe(previous.teams[0]!.entry!.id);
    const correction = fixtureClaim("correction", { kind: "entry_correction", supersedes: ["warmup"], relationAuthority: "original_author", unit: fixtureUnit(["Holmberg", "Point", "Kucherov"]) });
    const revised = reconcileEntry({ game: fixtureGame, teamId: 14, claims: [fixtureClaim(), correction], previous: previous.teams[0]!.entry, now: fixtureNow });
    incoming.teams[0]!.entry = revised; incoming.teams[0]!.entryRevisions = [previous.teams[0]!.entry!, revised];
    expect(mergeFrozenEntries(previous, incoming).teams[0]!.entry!.id).toBe(revised.id);
    render(<GameLineSnapshots data={incoming} />);
    expect(screen.getByText(/Lineup corrected · revision \d+ · Corrected by the original source/)).toBeTruthy();
    expect(screen.getByText("Revision history (2)")).toBeTruthy();
    expect(screen.getAllByText((_, node) => node?.tagName === "P" && /^Corrected by the original source · /.test(node.textContent ?? "")).length).toBeGreaterThan(0);
  });
  it("shows plain copy, never internal wording, for a retained frozen entry", () => {
    const previous = fixtureResponse(); const incoming = fixtureResponse();
    incoming.teams[0]!.entry = { ...incoming.teams[0]!.entry!, id: "unexpected", units: [] };
    render(<GameLineSnapshots data={mergeFrozenEntries(previous, incoming)} />);
    expect(screen.getByText("The lineup changed without a confirmed correction, so we kept the lineup set at puck drop.")).toBeTruthy();
    expect(screen.queryByText(/correction chain/)).toBeNull();
  });
  it("switches games via selector and preserves empty history states", () => {
    const change = vi.fn(); const data = fixtureResponse(0);
    render(<GameLineSnapshots data={data} onGameChange={change} />);
    fireEvent.change(screen.getByLabelText("Game"), { target: { value: String(fixtureNext.id) } });
    expect(change).toHaveBeenCalledWith(fixtureNext.id);
    expect(screen.getByText("No in-game updates yet.")).toBeTruthy();
  });
  it("distinguishes no game, unknown game state and disabled publishing", () => {
    const none = fixtureResponse(0); none.game = null; none.status = "no_game";
    const view = render(<GameLineSnapshots data={none} />);
    expect(screen.getByRole("status").textContent).toContain("No live or upcoming game for this team.");
    const unknown = fixtureResponse(0); unknown.game = { ...fixtureGame, phase: "unknown" };
    view.rerender(<GameLineSnapshots data={unknown} />);
    expect(screen.getByRole("status").textContent).toContain("can't read the game state");
    const disabled = fixtureResponse(0); disabled.enabled = false; disabled.status = "disabled";
    view.rerender(<GameLineSnapshots data={disabled} />);
    expect(view.container.innerHTML).toBe("");
  });
});
describe("loading and automatic refresh", () => {
  it("distinguishes loading and renders nothing when publishing is disabled", async () => {
    let resolve: (value: unknown) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise((done) => { resolve = done; })));
    const view = render(<ProjectedLineups teamId={14} />);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    await act(async () => resolve({ ok: true, json: async () => ({ enabled: false, sets: [], reports: [] }) }));
    expect(view.container.innerHTML).toBe("");
    expect(screen.queryByText(/disabled/i)).toBeNull();
  });
  it("shows an unavailable state when the first load fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    render(<ProjectedLineups teamId={14} />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByRole("status").textContent).toContain("unavailable right now");
  });
  it("refreshes observations while retaining frozen entry, then shows a stale note when a refresh fails", async () => {
    vi.useFakeTimers();
    const next = fixtureResponse(2); next.teams[0]!.entry = { ...next.teams[0]!.entry!, id: "silent-replacement", units: [] };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => fixtureResponse() })
      .mockResolvedValueOnce({ ok: true, json: async () => next })
      .mockResolvedValueOnce({ ok: false }));
    render(<ProjectedLineups teamId={14} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("Mikheyev — Point — Kucherov")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(60_000); await Promise.resolve(); });
    expect(screen.getByRole("tab", { name: "In-game updates (2)" })).toBeTruthy();
    expect(screen.getByText("Mikheyev — Point — Kucherov")).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(60_000); await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText(/Couldn't refresh. Showing lineups as of/)).toBeTruthy();
    expect(screen.getByText("Mikheyev — Point — Kucherov")).toBeTruthy();
  });
});

describe("PPCF carried unit with a newer practice note (MTL–COL 2026020397)", () => {
  const response = (game: typeof game0397, claims: Parameters<typeof reconcilePP>[0]["claims"]): GameLinesResponse => {
    const data = fixtureResponse(0);
    const games = [game0356, game0397];
    return { ...data, game, games, teams: [{ ...data.teams[0]!, teamId: 21, abbreviation: "COL", entry: null, entryRevisions: [], fallback: null,
      ppDefaults: reconcilePP({ game, teamId: 21, games, claims, now: "2026-11-26T02:00:00Z", carryForward: true }) }], entryView: { mode: "expected", frozenAt: null, basis: null } };
  };
  it("renders the carried unit with the practice note", () => {
    render(<GameLineSnapshots data={response(game0397, [curtisBound, rawal(1), rawal(2)])} />);
    const pp1 = screen.getByRole("group", { name: "Power play 1" });
    expect(within(pp1).getByText(/^Carried forward from/)).toBeTruthy();
    expect(within(pp1).getByText("T.J. Hughes — Nazem Kadri — Artturi Lehkonen — Martin Necas — Devon Toews")).toBeTruthy();
    const note = within(pp1).getByRole("group", { name: "Newer practice units differ" });
    expect(within(note).getAllByText("* Practice, not confirmed for this game")).toHaveLength(2);
    expect(within(note).getByRole("link", { name: "@evanrawal" }).getAttribute("href")).toBe("https://x.com/evanrawal/status/2125298833580339606");
    expect(within(note).getByText(/Cale Makar/)).toBeTruthy();
    expect(within(pp1).queryByText("Confirmed")).toBeNull();
    expect(screen.queryByText(/cleared/i)).toBeNull();
    expect(within(screen.getByRole("group", { name: "Power play 2" })).getByText("No PP2 report yet.")).toBeTruthy();
  });
  it("labels the corroborated in-game report on its own game as reporter-confirmed", () => {
    render(<GameLineSnapshots data={response({ ...game0356, phase: "final" }, [curtisBound])} />);
    const pp1 = screen.getByRole("group", { name: "Power play 1" });
    expect(within(pp1).getByText("Reporter-confirmed")).toBeTruthy();
    expect(within(pp1).queryByText("Confirmed")).toBeNull();
  });
  it("labels an in-game report bound by period time (no penalty clue) as reporter-confirmed too", () => {
    const timed = { ...curtisBound, binding: { ...curtisBound.binding, evidence: ["live_game:2026020356", "binding_basis:period_time", "personnel_verified_no_penalty_clue", "faceoff_before_publication:unverified"] } };
    render(<GameLineSnapshots data={response({ ...game0356, phase: "final" }, [timed])} />);
    expect(within(screen.getByRole("group", { name: "Power play 1" })).getByText("Reporter-confirmed")).toBeTruthy();
  });
});
