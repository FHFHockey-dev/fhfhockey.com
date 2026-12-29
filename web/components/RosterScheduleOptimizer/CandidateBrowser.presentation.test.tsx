import { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import CandidateBrowser, { alternativeShown, comparisonRequests, noAddsRemain, noRankingReason } from "./CandidateBrowser";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";
import type { PlanStep, PlanningPlayer, PlanningSnapshot } from "lib/rosterScheduleOptimizer/planningTypes";
import type { CandidateComparison, CandidateDiagnostic } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";

const fixture = vi.hoisted(() => ({ candidates: undefined as CandidateComparison[] | undefined, diagnostics: undefined as CandidateDiagnostic[] | undefined, goalieBoost: undefined as boolean | undefined, retained: false, weekPlan: undefined as PlanStep[] | undefined }));
vi.mock("hooks/useCandidateMetrics", () => ({ useCandidateMetrics: () => ({ metrics: fixture.candidates ? { candidates: fixture.retained ? [...fixture.candidates] : fixture.candidates, diagnostics: fixture.diagnostics, goalieBoost: fixture.goalieBoost } : undefined, loading: false, error: null, retained: fixture.retained, weekPlan: fixture.weekPlan, expired: false, isExpired: () => false }) }));
afterEach(() => { cleanup(); fixture.candidates = undefined; fixture.diagnostics = undefined; fixture.goalieBoost = undefined; fixture.retained = false; fixture.weekPlan = undefined; vi.useRealTimers(); });
it("starts with individual cards and respects the selected result count when filtering and expanding", () => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = Array.from({ length: 12 }, (_, index) => ({ id: String(index), nhlId: null, name: `Candidate ${index}`,
    teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater", availability: "free_agent", ownership: null,
    canDrop: true, holdValue: null, reserveEligibility: [] }));
  const snapshot: PlanningSnapshot = { id: "presentation", context: workspace.context, rules: workspace.rules, games: [], players,
    roster: [], lockedAssignments: [], forecasts: [], realized: {}, opponent: null, evidence: {} };
  const props = { players, rosterIds: new Set<string>(), snapshot,
    intent: { ...workspace.intent, alternativeCount: 5 as const }, fits: [], manual: true, select: vi.fn(), add: vi.fn(), markAvailable: vi.fn() };
  const view = render(<CandidateBrowser {...props} />);
  expect(screen.getAllByRole("article")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  expect(screen.getAllByRole("article")).toHaveLength(10);
  fireEvent.click(screen.getByText("Find & filter"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Candidate 11" } });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "" } });
  expect(screen.getAllByRole("article")).toHaveLength(5);
  view.rerender(<CandidateBrowser {...props} intent={{ ...props.intent, alternativeCount: 10 }} />);
  expect(screen.getAllByRole("article")).toHaveLength(10);
});

it("lists goalie options that add expected starts first only while the goalie minimum may be missed", () => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = ["skater", "goalie"].map(id => ({ id, nhlId: null, name: id, teamAbbreviation: "CAR",
    eligiblePositions: [id === "goalie" ? "G" : "C"], playerClass: id === "goalie" ? "goalie" : "skater", availability: "free_agent",
    ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  fixture.candidates = players.map(player => ({ playerId: player.id, complete: true, plans: [{ objective: "outcome", steps: [], netAGP: 1,
    netPoints: player.id === "goalie" ? 1 : 5, netGoalieStarts: player.id === "goalie" ? 0.8 : 0, dropped: [], displacedPlayerIds: [] }] }));
  const props = { players, rosterIds: new Set<string>(), snapshot: null, intent: workspace.intent, fits: [], manual: true,
    select: vi.fn(), add: vi.fn(), markAvailable: vi.fn() };
  const ids = () => screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"));
  const view = render(<CandidateBrowser {...props} />);
  expect(ids()).toEqual(["skater", "goalie"]);
  expect(screen.queryByText(/Helps your goalie minimum/)).toBeNull();
  fixture.goalieBoost = true;
  view.rerender(<CandidateBrowser {...props} />);
  expect(ids()).toEqual(["goalie", "skater"]);
  expect(screen.getByText("Helps your goalie minimum: +0.8 starts")).toBeTruthy();
});

it.each([6, 3])("shares one display budget across %i supported and unavailable points candidates", count => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = Array.from({ length: count * 2 }, (_, index) => ({ id: String(index), nhlId: null,
    name: index < count ? `Supported ${index}` : `Unavailable ${index - count}`,
    teamAbbreviation: index < count ? "CAR" : "BOS", eligiblePositions: [index < count ? "C" : "RW"],
    playerClass: "skater", availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  fixture.candidates = players.map((player, index) => ({ playerId: player.id, complete: true,
    plans: [{ objective: "outcome", steps: [], netAGP: index < count ? 1 : count * 2 - index,
      netPoints: index < count ? count - index : null, dropped: [], displacedPlayerIds: [] }] }));
  const props = { players: [...players].reverse(), rosterIds: new Set<string>(), snapshot: null,
    intent: { ...workspace.intent, alternativeCount: 5 as const }, fits: [], manual: true, select: vi.fn(), add: vi.fn(), markAvailable: vi.fn() };
  const view = render(<CandidateBrowser {...props} />);
  const ids = () => screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"));
  expect(ids()).toEqual(players.slice(0, 5).map(player => player.id));
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  expect(ids()).toEqual(players.slice(0, 10).map(player => player.id));
  for (const article of screen.getAllByRole("article").slice(count)) {
    expect(within(article).getByText("unknown", { selector: "strong" }).getAttribute("title")).toBe("Not enough projection data yet");
  }
  if (count === 6) {
    expect(screen.getByLabelText("Result 10")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
    expect(ids()).toEqual(players.map(player => player.id));
  }
  expect(screen.queryByRole("button", { name: /^Show more recommendations/ })).toBeNull();
  view.rerender(<CandidateBrowser {...props} intent={{ ...props.intent, alternativeCount: 10 }} />);
  expect(ids()).toEqual(players.slice(0, 10).map(player => player.id));
  view.rerender(<CandidateBrowser {...props} />);
  expect(ids()).toEqual(players.slice(0, 5).map(player => player.id));

  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  fireEvent.click(screen.getByText("Find & filter"));
  fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "BOS" } });
  expect(ids()).toEqual(players.slice(count, count + 5).map(player => player.id));
  fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "" } });
  expect(ids()).toEqual(players.slice(0, 5).map(player => player.id));
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  fireEvent.change(screen.getByRole("combobox", { name: "Position" }), { target: { value: "RW" } });
  expect(ids()).toEqual(players.slice(count, count + 5).map(player => player.id));
  fireEvent.change(screen.getByRole("combobox", { name: "Position" }), { target: { value: "" } });
  expect(ids()).toEqual(players.slice(0, 5).map(player => player.id));
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Unavailable 2" } });
  expect(ids()).toEqual([String(count + 2)]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "" } });
  expect(ids()).toEqual(players.slice(0, 5).map(player => player.id));
});

function discoveryFixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-13T12:00:00Z"));
  const workspace = defaultWorkspace();
  workspace.context = { ...workspace.context, startDate: "2026-10-12", endDate: "2026-10-18", asOf: "2026-10-13T12:00:00Z" };
  const players: PlanningPlayer[] = [
    { id: "alpha", nhlId: 1, nhlTeamId: 1, name: "Alpha Unknown", teamAbbreviation: "AAA", eligiblePositions: ["C"], playerClass: "skater", availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] },
    { id: "zulu", nhlId: 2, nhlTeamId: 2, name: "Zulu Unknown", teamAbbreviation: "ZZZ", eligiblePositions: ["C"], playerClass: "skater", availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] },
    { id: "missing", nhlId: 3, name: "Missing Team", teamAbbreviation: "AAA", eligiblePositions: ["C"], playerClass: "skater", availability: "unknown", ownership: null, canDrop: null, holdValue: null, reserveEligibility: [] },
  ];
  const snapshot: PlanningSnapshot = { id: "partial", context: workspace.context, rules: workspace.rules, games: [], players,
    roster: [], lockedAssignments: [], forecasts: [], realized: {}, opponent: null, evidence: { schedule: { source: "fixture", asOf: null, seasonId: workspace.context.seasonId, completeness: "partial", limitations: [] } } };
  return { players, rosterIds: new Set<string>(), snapshot, intent: workspace.intent, fits: [], manual: false, select: vi.fn(), add: vi.fn(), markAvailable: vi.fn() };
}
it("shows652knownand197unknownof849 and puts known inputs first without hiding unknown players", () => {
  const props = discoveryFixture(), template = props.players[0];
  const known = Array.from({ length: 652 }, (_, index) => ({ ...template, id: `known-${index}`, name: `Zulu Known ${String(index).padStart(3, "0")}`,
    nhlTeamId: 2, teamAbbreviation: "ZZZ", eligibilityVerified: true, availability: "free_agent" as const }));
  const unknown = Array.from({ length: 197 }, (_, index) => ({ ...template, id: `unknown-${index}`, name: `Alpha Unverified ${String(index).padStart(3, "0")}`,
    nhlTeamId: 1, eligibilityVerified: false }));
  props.players = [...unknown, ...known]; props.snapshot.players = props.players;
  props.intent = { ...props.intent, alternativeCount: 5 };
  const game = (id: number, day: string, teamId: number) => ({ id, gameDate: day, startTimeUTC: `${day}T23:00:00Z`, homeTeam: { id: teamId }, awayTeam: { id: 9 }, gameState: "FUT", season: 20262027, gameType: 2 });
  const calendar = { complete: true, error: null, teams: [], games: [game(1, "2026-10-14", 1), game(2, "2026-10-15", 1), game(3, "2026-10-16", 2)] } as import("./canonicalSchedule").CanonicalSchedule;
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  render(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getByText("197 players are missing league positions or availability, so they can't be ranked.")).toBeTruthy();
  expect(screen.getAllByRole("article").map(row => row.getAttribute("data-rso-candidate-id"))).toEqual(known.slice(0, 5).map(row => row.id));
  fireEvent.click(screen.getByRole("button", { name: "By Team" }));
  expect(screen.getAllByText(/^(AAA|ZZZ) · \d+ players$/).map(row => row.textContent)).toEqual(["ZZZ · 652 players", "AAA · 197 players"]);
  fireEvent.click(screen.getByRole("button", { name: "All players" }));
  fireEvent.click(screen.getByText("Find & filter"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Alpha Unverified" } });
  expect(screen.getAllByRole("article").map(row => row.getAttribute("data-rso-candidate-id"))).toEqual(unknown.slice(0, 5).map(row => row.id));
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  expect(screen.getAllByRole("article")).toHaveLength(10);
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});
it("separates known, partly known and unusable input facts without granting waiver or plan readiness", () => {
  const props = discoveryFixture(), template = props.players[0];
  props.players = [
    { ...template, id: "free", name: "Free Agent", eligibilityVerified: true, availability: "free_agent" },
    { ...template, id: "manager", name: "Manager Confirmed", eligibilityVerified: true, availability: "manager_available" },
    { ...template, id: "waiver", name: "Waiver Player", eligibilityVerified: true, availability: "waivers", waiverClearsAt: null },
    { ...template, id: "eligibility", name: "Positions Only", eligibilityVerified: true },
    { ...template, id: "availability", name: "Class Mismatch", eligibilityVerified: true, eligiblePositions: ["G"], availability: "free_agent" },
    { ...template, id: "neither", name: "Neither Known", eligibilityVerified: false },
  ];
  props.snapshot.players = props.players;
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  render(<CandidateBrowser {...props} />);
  expect(screen.getByText("3 players are missing league positions or availability, so they can't be ranked.")).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});
it("asks for a roster instead of the loading copy when the roster is empty", () => {
  render(<CandidateBrowser {...discoveryFixture()} emptyRoster />);
  expect(screen.getByRole("status").textContent).toBe("Add your roster to rank free agents for it.");
});

it("says swaps are updating while a protection-only edit keeps the previous rankings on screen (TJ, 2026-11-23)", () => {
  const { unmount } = render(<CandidateBrowser {...discoveryFixture()} />);
  expect(screen.queryByText("Updating swaps for your Drop choices…")).toBeNull();
  unmount();
  fixture.retained = true;
  render(<CandidateBrowser {...discoveryFixture()} />);
  expect(screen.getByText("Updating swaps for your Drop choices…").getAttribute("role")).toBe("status");
});

it("says nobody is marked available, not that rankings are loading, once projections have loaded (TJ 2026-11-23)", () => {
  const props = discoveryFixture();
  const loaded = { ...props.snapshot!, forecasts: [{ playerId: "alpha", gameId: "g1" }] } as unknown as PlanningSnapshot;
  render(<CandidateBrowser {...props} snapshot={loaded} manual />);
  expect(screen.getByRole("status").textContent).toBe("Showing all players: none are marked available in your league yet. Import Yahoo or use a card's ⋯ menu to mark them.");
});

it("closes the phone Filters dropdown after a team is picked, and keeps it open on desktop (TJ 2026-11-23)", () => {
  for (const phone of [true, false]) {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query.includes("max-width: 640px") }));
    const { container, unmount } = render(<CandidateBrowser {...discoveryFixture()} />);
    const details = container.querySelector("details")!; details.open = true;
    fireEvent.change(screen.getByRole("combobox", { name: "Team" }), { target: { value: "AAA" } });
    expect(details.open).toBe(!phone);
    unmount(); vi.unstubAllGlobals();
  }
});

it("leaves unavailable comparisons unranked and names alphabetical browsing for either selected net sort", () => {
  const props = discoveryFixture();
  props.snapshot.rules.unsupported = ["Retained roster inputs are unverified; this is provisional schedule analysis."];
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  render(<CandidateBrowser {...props} />);
  const ids = () => screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"));
  expect(ids()).toEqual(["alpha", "missing", "zulu"]);
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  expect(screen.getByRole("status").textContent).toBe("Rankings appear once projections and schedules load.");
  const why = screen.getByText("Why some players aren't ranked").closest("details") as HTMLDetailsElement;
  expect(why.open).toBe(false);
  const missing = within(screen.getByRole("list", { name: "Why some players aren't ranked" }));
  expect(missing.getByText("This week's NHL schedule isn't fully loaded yet.")).toBeTruthy();
  expect(missing.getByText(/League scoring settings are missing/)).toBeTruthy();
  expect(missing.getByText("Your league's add rules (timing or moves left) aren't set yet.")).toBeTruthy();
  expect(missing.getByText("3 players are missing league positions or availability, so they can't be ranked.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "By more starts" }));
  expect(ids()).toEqual(["alpha", "missing", "zulu"]);
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});
it.each(["points", "schedule"])("labels evaluated fit results and preserves %s ordering ahead of discovery names", mode => {
  const props = discoveryFixture();
  fixture.candidates = props.players.slice(0, 2).map((player, index) => ({ playerId: player.id, complete: true,
    plans: [{ objective: "outcome", steps: [], netAGP: index ? 3 : 1, netPoints: mode === "points" ? index ? 8 : 2 : null, dropped: [], displacedPlayerIds: [] }] }));
  render(<CandidateBrowser {...props} />);
  expect(screen.queryByText("Rankings appear once projections and schedules load.")).toBeNull();
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["zulu", "alpha", "missing"]);
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(2);
});
it("connects actual candidate states while distinguishing display-only players from the worker snapshot", () => {
  const props = discoveryFixture();
  props.snapshot.players = props.players.filter(player => player.id !== "missing");
  fixture.candidates = [];
  fixture.diagnostics = props.snapshot.players.map((player, index) => ({ playerId: player.id,
    status: index ? "not_selected" : "filtered", stopReason: index ? "candidate_limit" : "filtered",
    generated: 0, skipped: 0, evaluated: 0, illegal: 0, unverifiedBudget: 0, retained: 0,
    reasons: [index ? "Outside the bounded candidate evaluation set." : "League availability is not verified for acquisition."] }));
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  render(<CandidateBrowser {...props} />);
  const cards = new Map(screen.getAllByRole("article").map(article => [article.getAttribute("data-rso-candidate-id"), within(article)]));
  expect(cards.get("alpha")!.queryByRole("button", { name: "Compare this player" })).toBeNull();
  expect(cards.get("zulu")!.getByRole("button", { name: "Compare this player" })).toBeTruthy();
  expect(cards.get("missing")!.queryByRole("button", { name: "Compare this player" })).toBeNull();
  expect(screen.getByText(/1 player wasn't compared automatically/)).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});
it("shares command-bar search with candidate filtering and resets the display budget without changing intent", () => {
  const fixtureProps = discoveryFixture();
  const players = Array.from({ length: 12 }, (_, index) => ({ ...fixtureProps.players[0], id: String(index), name: `Candidate ${index}` }));
  const props = { ...fixtureProps, players, intent: { ...fixtureProps.intent, alternativeCount: 5 as const } };
  const originalIntent = JSON.stringify(props.intent);
  const changeSearch = vi.fn();
  const view = render(<CandidateBrowser {...props} searchQuery="" changeSearch={changeSearch} />);
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  expect(screen.getAllByRole("article")).toHaveLength(10);
  view.rerender(<CandidateBrowser {...props} searchQuery="Candidate 11" changeSearch={changeSearch} />);
  expect(screen.getAllByRole("article")).toHaveLength(1);
  fireEvent.click(screen.getByText("Find & filter"));
  expect((screen.getByRole("searchbox", { name: "Find candidate" }) as HTMLInputElement).value).toBe("Candidate 11");
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Candidate 10" } });
  expect(changeSearch).toHaveBeenLastCalledWith("Candidate 10");
  view.rerender(<CandidateBrowser {...props} searchQuery="" changeSearch={changeSearch} />);
  expect(screen.getAllByRole("article")).toHaveLength(5);
  expect(JSON.stringify(props.intent)).toBe(originalIntent);
});
it("orders unranked discovery by verified upcoming team games without inventing net gains or availability", () => {
  const props = discoveryFixture();
  const game = (id: number, date: string, homeId: number) => ({ id, gameDate: date, startTimeUTC: `${date}T23:00:00Z`, homeTeam: { id: homeId }, awayTeam: { id: 9 }, gameState: "FUT", season: props.snapshot.context.seasonId, gameType: 2 });
  const calendar = { complete: true, error: null, teams: [], games: [game(1, "2026-10-12", 1), game(2, "2026-10-14", 2), game(3, "2026-10-16", 2)] } as import("./canonicalSchedule").CanonicalSchedule;
  const view = render(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["zulu", "alpha", "missing"]);
  expect(screen.getByText("2 upcoming games")).toBeTruthy();
  expect(screen.getByText("0 upcoming games")).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  for (const article of screen.getAllByRole("article")) {
    expect(within(article).queryByLabelText("Net plan comparison")).toBeNull();
    expect(within(article).queryByRole("button", { name: /^Choose this move/ })).toBeNull();
  }
  fixture.candidates = [{ playerId: "alpha", complete: true, plans: [{ objective: "outcome", steps: [], netAGP: 1, netPoints: 3, dropped: [], displacedPlayerIds: [] }] }];
  view.rerender(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["alpha", "zulu", "missing"]);
  expect(screen.getAllByLabelText(/^Result /)).toHaveLength(1);
  expect(screen.getByText("+3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "By more starts" }));
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["alpha", "zulu", "missing"]);
  fixture.candidates = undefined;
  view.rerender(<CandidateBrowser {...props} calendar={{ ...calendar, complete: false }} />);
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["alpha", "missing", "zulu"]);
  expect(screen.queryByText("2 upcoming games")).toBeNull();
  view.rerender(<CandidateBrowser {...props} calendar={{ ...calendar, games: calendar.games.map(game => ({ ...game, startTimeUTC: undefined })) }} />);
  expect(screen.queryByText("2 upcoming games")).toBeNull();
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["alpha", "missing", "zulu"]);
});

it.each([
  ["LIVE", "2026-10-13T21:50:00Z", "2026-10-13T21:00:00Z", 0],
  ["LIVE", "2026-10-13T22:30:00Z", "2026-10-13T21:00:00Z", 0],
  ["CRIT", "2026-10-13T21:50:00Z", "2026-10-13T21:00:00Z", 0],
  ["FUT", "2026-10-13T21:50:00Z", "2026-10-13T21:00:00Z", 0],
  ["FUT", "2026-10-13T22:30:00Z", "2026-10-13T21:00:00Z", 1],
  ["FUT", "2026-10-13T22:30:00Z", "2026-10-13T23:00:00Z", 1],
  ["PRE", "2026-10-13T22:30:00Z", "2026-10-13T21:00:00Z", 1],
] as const)("uses current discovery time for %s at %s independent of saved cutoff %s", (gameState, startTimeUTC, savedCutoff, expected) => {
  const props = discoveryFixture();
  vi.setSystemTime(new Date("2026-10-13T22:00:00Z"));
  props.snapshot.context.asOf = savedCutoff;
  props.players = [props.players[1]];
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  const calendar = { complete: true, error: null, teams: [], games: [{ id: 1, gameDate: "2026-10-13", startTimeUTC,
    homeTeam: { id: 2 }, awayTeam: { id: 9 }, gameState, season: props.snapshot.context.seasonId, gameType: 2 }] } as import("./canonicalSchedule").CanonicalSchedule;
  render(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getByText(`${expected} upcoming game${expected === 1 ? "" : "s"}`)).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});
it("reclassifies elapsed starts on a later render without replacing saved planning inputs", () => {
  const props = discoveryFixture();
  vi.setSystemTime(new Date("2026-10-13T22:00:00Z"));
  props.snapshot.context.asOf = "2026-10-13T21:00:00Z";
  props.players = [props.players[1]];
  const before = JSON.stringify({ snapshot: props.snapshot, intent: props.intent });
  const calendar = { complete: true, error: null, teams: [], games: [{ id: 1, gameDate: "2026-10-13", startTimeUTC: "2026-10-13T22:30:00Z",
    homeTeam: { id: 2 }, awayTeam: { id: 9 }, gameState: "FUT", season: props.snapshot.context.seasonId, gameType: 2 }] } as import("./canonicalSchedule").CanonicalSchedule;
  const view = render(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getByText("1 upcoming game")).toBeTruthy();
  vi.setSystemTime(new Date("2026-10-13T22:30:00Z"));
  view.rerender(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.getByText("0 upcoming games")).toBeTruthy();
  expect(JSON.stringify({ snapshot: props.snapshot, intent: props.intent })).toBe(before);
});

it("withholds upcoming totals when canonical game state is missing rather than inventing a future game", () => {
  const props = discoveryFixture();
  props.players = [props.players[1]];
  const calendar = { complete: true, error: null, teams: [], games: [{ id: 1, gameDate: "2026-10-14", startTimeUTC: "2026-10-14T23:00:00Z",
    homeTeam: { id: 2 }, awayTeam: { id: 9 }, season: props.snapshot.context.seasonId, gameType: 2 }] } as import("./canonicalSchedule").CanonicalSchedule;
  render(<CandidateBrowser {...props} calendar={calendar} />);
  expect(screen.queryByText(/upcoming game/)).toBeNull();
  expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
});

it("tells category managers that each card carries the whole swap's category gains and losses (W7)", () => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = [{ id: "c", nhlId: null, name: "Category Candidate", teamAbbreviation: "CAR", eligiblePositions: ["C"],
    playerClass: "skater", availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }];
  const snapshot: PlanningSnapshot = { id: "categories", context: workspace.context, games: [], players, roster: [], lockedAssignments: [], forecasts: [],
    rules: { ...workspace.rules, scoring: { mode: "categories", weights: {}, categories: [{ key: "GOALS", direction: "higher" }] } },
    realized: {}, opponent: null, evidence: {} };
  render(<CandidateBrowser players={players} rosterIds={new Set()} snapshot={snapshot} intent={workspace.intent} fits={[]} manual
    select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} />);
  expect(screen.getByText("Ranked by more starts. Each card shows the category gains and losses for the whole swap.")).toBeTruthy();
});

it("shows the best plan with a different drop under its card as an alternative, without re-ranking (VORP S1)", () => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = ["a", "b", "d1", "d2"].map(id => ({ id, nhlId: null, name: `Synthetic ${id}`, teamAbbreviation: "CAR",
    eligiblePositions: [id.startsWith("d") ? "D" : "C"], playerClass: "skater", availability: id.startsWith("d") ? "rostered" : "free_agent",
    ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const plan = (drop: string, netPoints: number, netAGP: number) => ({ objective: "outcome" as const, netAGP, netPoints, displacedPlayerIds: [],
    dropped: [{ playerId: drop, lostAGP: 1, lostPoints: 1 }], steps: [{ id: `add:${drop}`, type: "add" as const, playerId: "x", dropPlayerId: drop,
      at: "2026-10-05T00:00:00Z", effectiveAt: "2026-10-05T00:00:00Z", conditional: false, dependsOn: [] }] });
  // a's alternative (+9) beats b's representative (+4), yet b's own plan still ranks the cards.
  fixture.candidates = [{ playerId: "a", complete: true, plans: [plan("d1", 3, 0)], alternatives: [plan("d2", 9, -1)], alternativesTruncated: 0 },
    { playerId: "b", complete: true, plans: [plan("d1", 4, 0)] }];
  render(<CandidateBrowser players={players} rosterIds={new Set(["d1", "d2"])} snapshot={null} intent={workspace.intent} fits={[]} manual
    select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} />);
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["b", "a"]);
  expect(screen.getByLabelText("Alternative for Synthetic a").textContent).toBe("Alternative: drop Synthetic d2 · Net Pts +9 · Net AGP -1");
  expect(screen.queryByLabelText("Alternative for Synthetic b")).toBeNull();
});

it("shows a close or other-goal alternative on the card and collapses the rest into an Other drop disclosure (VORP S4)", () => {
  const workspace = defaultWorkspace();
  const players: PlanningPlayer[] = ["a", "b", "c", "d1", "d2"].map(id => ({ id, nhlId: null, name: `Synthetic ${id}`, teamAbbreviation: "CAR",
    eligiblePositions: [id.startsWith("d") ? "D" : "C"], playerClass: "skater", availability: id.startsWith("d") ? "rostered" : "free_agent",
    ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const plan = (drop: string, netPoints: number, netAGP: number) => ({ objective: "outcome" as const, netAGP, netPoints, displacedPlayerIds: [],
    dropped: [{ playerId: drop, lostAGP: 1, lostPoints: 1 }], steps: [{ id: `add:${drop}`, type: "add" as const, playerId: "x", dropPlayerId: drop,
      at: "2026-10-05T00:00:00Z", effectiveAt: "2026-10-05T00:00:00Z", conditional: false, dependsOn: [] }] });
  // a: 9.5 vs 10 (within 1) → shown. b: 6 vs 10 with fewer AGP → collapsed. c: 4 vs 10 but +1 AGP more → shown.
  fixture.candidates = [{ playerId: "a", complete: true, plans: [plan("d1", 10, 1)], alternatives: [plan("d2", 9.5, 1)] },
    { playerId: "b", complete: true, plans: [plan("d1", 10, 1)], alternatives: [plan("d2", 6, 0)] },
    { playerId: "c", complete: true, plans: [plan("d1", 10, 1)], alternatives: [plan("d2", 4, 2)] }];
  render(<CandidateBrowser players={players} rosterIds={new Set(["d1", "d2"])} snapshot={null} intent={workspace.intent} fits={[]} manual
    select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} />);
  const line = (id: string) => screen.getByLabelText(`Alternative for Synthetic ${id}`);
  expect(line("a").closest("details")).toBeNull();
  expect(line("c").closest("details")).toBeNull();
  const collapsed = line("b").closest("details") as HTMLDetailsElement;
  expect(collapsed.open).toBe(false);
  expect(within(collapsed).getByText("Other drop").tagName).toBe("SUMMARY");
  // The collapsed alternative keeps its own certified numbers; equal representatives still rank by name, whatever c's +2 AGP alternative.
  expect(line("b").textContent).toBe("Alternative: drop Synthetic d2 · Net Pts +6 · Net AGP 0");
  expect(screen.getAllByText("Other drop")).toHaveLength(1);
  expect(screen.getAllByRole("article").map(article => article.getAttribute("data-rso-candidate-id"))).toEqual(["a", "b", "c"]);
  // The same rule holds under By more starts: a's 9.5 is still within a point, b's 6 is not.
  fireEvent.click(screen.getByRole("button", { name: "By more starts" }));
  expect(line("a").closest("details")).toBeNull();
  expect((line("b").closest("details") as HTMLDetailsElement).open).toBe(false);
});
it("decides alternative relevance by Net Pts within the larger of 1 point and 10%, or more Net AGP; starts only in category leagues (VORP S4)", () => {
  const plan = (netPoints: number | null, netAGP: number | null) => ({ objective: "outcome" as const, netAGP, netPoints, displacedPlayerIds: [], dropped: [], steps: [] });
  expect(alternativeShown(plan(20, 2), plan(18, 1), false)).toBe(true);
  expect(alternativeShown(plan(20, 2), plan(17.9, 2), false)).toBe(false);
  expect(alternativeShown(plan(3, 2), plan(2, 1), false)).toBe(true);
  expect(alternativeShown(plan(3, 2), plan(1.9, 2), false)).toBe(false);
  expect(alternativeShown(plan(-5, 0), plan(-6, 0), false)).toBe(true);
  expect(alternativeShown(plan(3, 2), plan(null, 3), false)).toBe(true);
  expect(alternativeShown(plan(3, 2), plan(null, 2), false)).toBe(false);
  // Schedule-only comparisons (no Net Pts) and category leagues: only more Net AGP shows the line.
  expect(alternativeShown(plan(null, 2), plan(null, 2), false)).toBe(false);
  expect(alternativeShown(plan(null, 2), plan(null, 3), false)).toBe(true);
  expect(alternativeShown(plan(null, 2), plan(null, 2), true)).toBe(false);
  expect(alternativeShown(plan(null, 2), plan(null, 3), true)).toBe(true);
});
it("knows no add plan can exist only when every period in the range has a known allowance under one add (VORP S4)", () => {
  const workspace = defaultWorkspace(new Date("2026-10-26T15:00:00Z"));
  const period = { id: "week", start: "2026-10-26T04:00:00Z", end: "2026-11-02T05:00:00Z", remaining: 0, source: "provider" as const };
  const snapshot = (periods: typeof period[], cost: number | null = 1): PlanningSnapshot => ({ id: "budget", games: [], players: [], roster: [], lockedAssignments: [],
    forecasts: [], realized: {}, opponent: null, evidence: {}, context: { ...workspace.context, startDate: "2026-10-26", endDate: "2026-11-01", timeZone: "America/New_York", asOf: "2026-10-26T15:00:00Z" },
    rules: { ...workspace.rules, acquisitionCost: cost, periods } });
  expect(noAddsRemain(snapshot([period]))).toBe(true);
  expect(noAddsRemain(snapshot([{ ...period, remaining: 1 }]))).toBe(false);
  expect(noAddsRemain(snapshot([{ ...period, remaining: null as unknown as number }]))).toBe(false);
  expect(noAddsRemain(snapshot([{ ...period, source: "unknown" as never }]))).toBe(false);
  expect(noAddsRemain(snapshot([period], null))).toBe(false);
  expect(noAddsRemain(snapshot([]))).toBe(false);
  expect(noAddsRemain(null)).toBe(false);
  // A reset inside the range brings adds back, so a plan can still exist.
  expect(noAddsRemain(snapshot([{ ...period, end: "2026-10-29T04:00:00Z" }, { ...period, id: "next", start: "2026-10-29T04:00:00Z", remaining: 2 }]))).toBe(false);
  // An ended period does not count.
  expect(noAddsRemain(snapshot([{ ...period, id: "past", start: "2026-10-19T04:00:00Z", end: "2026-10-26T04:00:00Z", remaining: 3 }, period]))).toBe(true);
});
// F-24 (TJ 2026-12-06): with projections loaded and free agents present, an empty ranking names its cause; the
// "appear once projections load" line is kept for when they really haven't loaded.
it("names why nothing ranked once projections have loaded, instead of saying they are still loading", () => {
  const props = discoveryFixture();
  props.players.forEach(player => { player.availability = "free_agent"; });
  const reason = (playerId: string, status: CandidateDiagnostic["status"], reasons: string[]): CandidateDiagnostic =>
    ({ playerId, status, stopReason: "exhausted", generated: 1, skipped: 0, evaluated: 1, illegal: 1, unverifiedBudget: 0, retained: 0, reasons });
  fixture.candidates = props.players.map(player => ({ playerId: player.id, complete: true, plans: [] }));
  fixture.diagnostics = [reason("alpha", "rejected", ["Drop conflicts with locked assignment for x."]),
    reason("zulu", "rejected", ["Drop conflicts with locked assignment for x.", "Other"]), reason("missing", "filtered", ["Player is already on the original roster."])];
  const view = render(<CandidateBrowser {...props} projectionsLoaded={false} />);
  expect(screen.getByRole("status").textContent).toBe("Rankings appear once projections and schedules load.");
  view.rerender(<CandidateBrowser {...props} projectionsLoaded />);
  expect(screen.getByRole("status").textContent).toBe("No swap could be ranked for these dates. Drop conflicts with locked assignment for x.");
});
it("picks the most common compared reason, then a filter that applies to real candidates", () => {
  const row = (status: CandidateDiagnostic["status"], reasons: string[]): CandidateDiagnostic =>
    ({ playerId: reasons.join(), status, stopReason: "exhausted", generated: 0, skipped: 0, evaluated: 0, illegal: 0, unverifiedBudget: 0, retained: 0, reasons });
  expect(noRankingReason(undefined)).toBeNull();
  expect(noRankingReason([row("not_selected", ["Outside the bounded candidate evaluation set."])])).toBeNull();
  expect(noRankingReason([row("filtered", ["Player is already on the original roster."]), row("filtered", ["League availability is not verified for acquisition."]),
    row("filtered", ["No scheduled team game is in the selected range."])])).toBe("No scheduled team game is in the selected range.");
  expect(noRankingReason([row("filtered", ["No scheduled team game is in the selected range."]), row("no_proposals", ["Acquisition effective timing is unverified."])]))
    .toBe("Acquisition effective timing is unverified.");
});
it("keeps the loading message when adds remain and names the spent budget when they don't (VORP S4)", () => {
  const props = discoveryFixture();
  props.snapshot.rules = { ...props.snapshot.rules, acquisitionCost: 1,
    periods: [{ id: "week", start: "2026-10-12T00:00:00Z", end: "2026-10-19T00:00:00Z", remaining: 2, source: "provider" }] };
  const view = render(<CandidateBrowser {...props} />);
  expect(screen.getByRole("status").textContent).toBe("Rankings appear once projections and schedules load.");
  view.rerender(<CandidateBrowser {...props} snapshot={{ ...props.snapshot, rules: { ...props.snapshot.rules, periods: [{ ...props.snapshot.rules.periods[0], remaining: 0 }] } }} />);
  expect(screen.getByRole("status").textContent).toBe("No adds remain this period; adds return when the period resets.");
});

it.each([[false, "best"], [true, "best"], [false, "zero tie"], [true, "zero tie"]] as const)("keeps an Out player searchable but unranked, so he can't take a healthy player's ranked slot (categories: %s, Out gain: %s)", (categories, gain) => {
  // TJ 2026-11-16: whether the Out player has the best net value or ties a zero-gain healthy player for the last slot,
  // all five visible ranked slots go to healthy players.
  const workspace = defaultWorkspace();
  const base = { nhlId: null, teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater" as const, availability: "free_agent" as const,
    ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] };
  const players: PlanningPlayer[] = [{ ...base, id: "out", name: "Hurt Star", injury: { status: "O", label: "Out", note: null } },
    ...Array.from({ length: 5 }, (_, index) => ({ ...base, id: `fit${index}`, name: `Healthy Fit ${index}` }))];
  const net = (player: PlanningPlayer, index: number) => player.id === "out" ? gain === "best" ? [3, 9] : [0, 0]
    : gain === "zero tie" && player.id === "fit4" ? [0, 0] : [1, 6 - index];
  fixture.candidates = players.map((player, index) => ({ playerId: player.id, complete: true, plans: [{ objective: "outcome", steps: [], netAGP: net(player, index)[0],
    netPoints: net(player, index)[1], dropped: [], displacedPlayerIds: [], categoryComparisonVerified: true }] }));
  const rules = categories ? { ...workspace.rules, scoring: { mode: "categories" as const, weights: {}, categories: [{ key: "GOALS", direction: "higher" as const }] } } : workspace.rules;
  const snapshot: PlanningSnapshot = { id: "out-ranking", context: workspace.context, rules, games: [], players, roster: [], lockedAssignments: [],
    forecasts: [], realized: {}, opponent: null, evidence: {} };
  const props = { players, rosterIds: new Set<string>(), snapshot, intent: { ...workspace.intent, alternativeCount: 5 as const }, fits: [], manual: true,
    select: vi.fn(), add: vi.fn(), markAvailable: vi.fn(), selectPlan: vi.fn(), canSelectPlan: true };
  render(<CandidateBrowser {...props} />);
  const ids = () => screen.getAllByRole("article").map(card => card.getAttribute("data-rso-candidate-id"));
  expect(ids()).toEqual(["fit0", "fit1", "fit2", "fit3", "fit4"]);
  expect(screen.getAllByLabelText(/^Result \d$/).map(rank => rank.textContent)).toEqual(["1", "2", "3", "4", "5"]);
  expect(screen.getByText("Why some players aren't ranked")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Show more recommendations/ }));
  const out = screen.getAllByRole("article").find(card => card.getAttribute("data-rso-candidate-id") === "out")!;
  expect(ids().at(-1)).toBe("out");
  expect(within(out).queryByLabelText(/^Result /)).toBeNull();
  expect((within(out).getByRole("button", { name: /^Choose this move/ }) as HTMLButtonElement).disabled).toBe(true);
  // Still findable and inspectable by name.
  fireEvent.click(screen.getByText("Find & filter"));
  fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "Hurt" } });
  expect(ids()).toEqual(["out"]);
});

/** RSO correctness 2 (TJ #308): Best Fit never ranks a swap that loses to holding on the lineup goal. */
it.each([["points", "loser"], ["schedule", "fewer"]] as const)("lists swaps that lose to holding after the ranked ones, unranked and unusable (%s goal)", (preferredSort, losing) => {
  const workspace = defaultWorkspace();
  const nets: Record<string, [number, number | null]> = { loser: [3, -7], fewer: [-1, 9], fit: [1, 2], mystery: [2, null] };
  const players: PlanningPlayer[] = Object.keys(nets).map(id => ({ id, nhlId: null, name: id, teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater",
    availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  fixture.candidates = players.map(player => ({ playerId: player.id, complete: true, plans: [{ objective: "outcome", netAGP: nets[player.id][0], netPoints: nets[player.id][1], displacedPlayerIds: [],
    dropped: [{ playerId: "d", lostAGP: 1, lostPoints: 1 }], steps: [{ id: player.id, type: "add", playerId: player.id, dropPlayerId: "d", at: "2026-10-05T00:00:00Z", effectiveAt: "2026-10-05T00:00:00Z", conditional: false, dependsOn: [] }] }] }));
  const view = render(<CandidateBrowser players={players} rosterIds={new Set(["d"])} snapshot={null} intent={workspace.intent} fits={[]} manual preferredSort={preferredSort}
    select={vi.fn()} add={vi.fn()} selectPlan={vi.fn()} canSelectPlan markAvailable={vi.fn()} />);
  const check = () => {
    const cards = screen.getAllByRole("article"), last = cards.at(-1)!;
    expect(last.getAttribute("data-rso-candidate-id")).toBe(losing);
    expect(cards.map(card => within(card).queryByLabelText(/^Result /)?.textContent ?? null)).toEqual(["1", "2", "3", null]);
    expect(last.getAttribute("data-gain")).toBe("false");
    expect((within(last).getByRole("button", { name: /^Choose this move/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(last).getByText(/^No gain: /)).toBeTruthy();
  };
  check();
  // Re-sorting the list is not a change of goal.
  fireEvent.click(screen.getByRole("button", { name: preferredSort === "points" ? "By more starts" : "By projected points" }));
  check();
  // With only losing swaps, holding is named as the better choice.
  fixture.candidates = fixture.candidates!.filter(row => row.playerId === losing);
  view.rerender(<CandidateBrowser players={players.filter(player => player.id === losing)} rosterIds={new Set(["d"])} snapshot={null} intent={workspace.intent} fits={[]} manual preferredSort={preferredSort}
    select={vi.fn()} add={vi.fn()} selectPlan={vi.fn()} canSelectPlan markAvailable={vi.fn()} />);
  expect(screen.getByText("No swap we compared beats holding your roster.")).toBeTruthy();
});

it.each(["points", "schedule"] as const)("says Hold is still best only when a swap is uncertain and none is a sure gain (%s goal)", preferredSort => {
  const workspace = defaultWorkspace(), step = (id: string): PlanStep => ({ id, type: "add", playerId: id, dropPlayerId: "d", at: "2026-10-05T00:00:00Z", effectiveAt: "2026-10-05T00:00:00Z", conditional: false, dependsOn: [] });
  type Net = { starts: number; range?: [number, number]; points: number };
  const maybe: Net = { starts: 0.6, range: [-0.4, 1.6], points: 0 }, sure: Net = { starts: 1, points: 2 }, proven: Net = { starts: 1, range: [0.5, 1.5], points: 0 }, worse: Net = { starts: -1, points: -2 };
  const show = (nets: Record<string, Net>) => {
    cleanup();
    const players: PlanningPlayer[] = Object.keys(nets).map(id => ({ id, nhlId: null, name: id, teamAbbreviation: "CAR", eligiblePositions: ["G"], playerClass: "goalie", availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
    fixture.candidates = Object.entries(nets).map(([id, net]) => ({ playerId: id, complete: true, plans: [{ objective: preferredSort === "points" ? "outcome" : "agp", netAGP: net.starts, netPoints: net.points, displacedPlayerIds: [], dropped: [{ playerId: "d", lostAGP: 1, lostPoints: 1 }], steps: [step(id)],
      starts: { value: net.starts, skaterGames: 0, goalieStarts: net.starts, confirmedStarts: 0, unknownPlayerIds: net.range ? [id] : [], ...(net.range ? { range: net.range } : {}) } }] }));
    render(<CandidateBrowser players={players} rosterIds={new Set(["d"])} snapshot={null} intent={workspace.intent} fits={[]} manual preferredSort={preferredSort} select={vi.fn()} add={vi.fn()} selectPlan={vi.fn()} canSelectPlan markAvailable={vi.fn()} />);
    return screen.queryByText("Hold is still the best choice. Some goalies' chances of starting aren't known yet, so no swap we compared is a sure gain.");
  };
  expect(show({ maybe, worse })).toBeTruthy();
  expect(within(screen.getAllByRole("article")[0]).getByText(/^Uncertain: /)).toBeTruthy();
  expect((within(screen.getAllByRole("article")[0]).getByRole("button", { name: /^Choose this move/ }) as HTMLButtonElement).disabled).toBe(false);
  expect(show({ maybe, sure })).toBeNull(); expect(show({ maybe, proven })).toBeNull();
  expect(show({ worse })).toBeNull(); expect(screen.getByText("No swap we compared beats holding your roster.")).toBeTruthy();
  // Filtering the sure gain out of view doesn't make Hold the best choice.
  show({ maybe, sure }); fireEvent.click(screen.getByText("Find & filter")); fireEvent.change(screen.getByRole("searchbox", { name: "Find candidate" }), { target: { value: "maybe" } });
  expect(screen.getAllByRole("article")).toHaveLength(1); expect(screen.queryByText(/^Hold is still the best choice/)).toBeNull();
  // Nor when the week's plan is itself a sure gain.
  fixture.weekPlan = [step("maybe")]; expect(show({ maybe })).toBeNull();
});

it("ranks for the manager's category: the specialist first though he costs a start, unknown and worse swaps after, unranked (TJ #344)", () => {
  const workspace = defaultWorkspace();
  const names = ["busy", "specialist", "worse", "unknown"];
  const players: PlanningPlayer[] = names.map(id => ({ id, nhlId: null, name: id, teamAbbreviation: "CAR", eligiblePositions: ["C"], playerClass: "skater", availability: "free_agent",
    ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const plan = (id: string, netAGP: number, delta: number | null) => ({ objective: "agp" as const, steps: [{ id, type: "add" as const, playerId: id, at: "", effectiveAt: "", conditional: false, dependsOn: [] }], netAGP, netPoints: null, dropped: [], displacedPlayerIds: [],
    categoryBreakdown: [{ key: "SHOTS_ON_GOAL", direction: "higher" as const, ratio: false, multiplier: 1, before: 9, after: delta === null ? null : 9 + delta, delta, gain: null, sacrifice: null, components: null, opponent: null, coverage: delta === null ? "incomplete" as const : "known" as const, reason: null }] });
  fixture.candidates = [["busy", 3, 5], ["specialist", -1, 14], ["worse", 2, -1], ["unknown", 4, null]].map(([id, starts, delta]) => ({ playerId: id as string, complete: true, plans: [plan(id as string, starts as number, delta as number | null)] }));
  const categories = [{ key: "SHOTS_ON_GOAL", direction: "higher" as const }, { key: "HITS", direction: "higher" as const }];
  const snapshot = { id: "s", context: workspace.context, rules: { ...workspace.rules, scoring: { mode: "categories", weights: {}, categories } }, games: [], players, roster: [], lockedAssignments: [], forecasts: [], realized: {}, opponent: null, evidence: {} } as PlanningSnapshot;
  const onCategoryFocus = vi.fn(), onCompared = vi.fn();
  const props = { players, rosterIds: new Set<string>(), snapshot, intent: workspace.intent, fits: [], manual: true, select: vi.fn(), add: vi.fn(), markAvailable: vi.fn(), onCategoryFocus, onCompared };
  const cards = () => screen.getAllByRole("article").map(card => [card.getAttribute("data-rso-candidate-id"), card.getAttribute("data-ranked")]);
  const view = render(<CandidateBrowser {...props} />);
  expect(cards().filter(([, ranked]) => ranked === "true").map(([id]) => id)).toEqual(["unknown", "busy", "worse"]);
  expect(onCompared).toHaveBeenLastCalledWith(fixture.candidates);
  fireEvent.change(screen.getByRole("combobox", { name: "Rank for" }), { target: { value: "SHOTS_ON_GOAL" } });
  expect(onCategoryFocus).toHaveBeenLastCalledWith("SHOTS_ON_GOAL");
  view.rerender(<CandidateBrowser {...props} categoryFocus={categories[0]} />);
  expect(cards()).toEqual([["specialist", "true"], ["busy", "true"], ["worse", "false"], ["unknown", "false"]]);
  expect(screen.getByText(/^Ranked for SOG only/)).toBeTruthy();
  view.rerender(<CandidateBrowser {...props} categoryFocus={categories[1]} />);
  expect(cards().some(([, ranked]) => ranked === "true")).toBe(false);
  fireEvent.change(screen.getByRole("combobox", { name: "Rank for" }), { target: { value: "" } });
  expect(onCategoryFocus).toHaveBeenLastCalledWith(null);
});

it("keeps the manager's own Compare request when a category fills all forty places (TJ #344)", () => {
  const shortlist = Array.from({ length: 40 }, (_, index) => `s${index}`);
  const ids = comparisonRequests(["asked"], shortlist);
  expect([ids.length, ids[0], ids.at(-1)]).toEqual([40, "asked", "s38"]);
  // One he asked for who is also on the shortlist takes one place, not two.
  expect(new Set(comparisonRequests(["s0"], shortlist)).size).toBe(40);
});

it("reports settled comparisons once, and none while a protect edit keeps rebuilding them (TJ #344)", () => {
  const workspace = defaultWorkspace(), seen = vi.fn();
  const snapshot = { id: "s", context: workspace.context, rules: { ...workspace.rules, scoring: { mode: "categories", weights: {}, categories: [{ key: "HITS", direction: "higher" }] } }, games: [], players: [], roster: [], lockedAssignments: [], forecasts: [], realized: {}, opponent: null, evidence: {} } as PlanningSnapshot;
  fixture.candidates = [];
  // Like the page: each report is held in the parent's state, which renders the browser again.
  const Page = () => { const [, setCompared] = useState<CandidateComparison[]>([]), report = useCallback((rows: CandidateComparison[]) => { if (seen.mock.calls.length < 20) { seen(rows); setCompared(rows); } }, []);
    return <CandidateBrowser players={[]} rosterIds={new Set()} snapshot={snapshot} intent={workspace.intent} fits={[]} manual select={vi.fn()} add={vi.fn()} markAvailable={vi.fn()} onCompared={report} />; };
  const view = render(<Page />);
  expect(seen).toHaveBeenCalledTimes(1);
  fixture.retained = true;
  view.rerender(<Page />);
  view.rerender(<Page />);
  expect(seen).toHaveBeenCalledTimes(1);
});

/** A category league with goalie swaps: `unknown` ones turn on a start chance nobody has given. */
function goalieLeague(rows: Array<[id: string, delta: number, unknown: boolean]>) {
  const workspace = defaultWorkspace(), category = { key: "SAVES_GOALIE", direction: "higher" as const };
  const players: PlanningPlayer[] = rows.map(([id]) => ({ id, nhlId: null, name: id, teamAbbreviation: "CAR", eligiblePositions: ["G"], playerClass: "goalie", availability: "free_agent", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] }));
  const rebuild = (): CandidateComparison[] => rows.map(([id, delta, unknown]) => ({ playerId: id, complete: true, plans: [{ objective: "agp", steps: [{ id, type: "add", playerId: id, at: "", effectiveAt: "", conditional: false, dependsOn: [] }], netAGP: 0.5, netPoints: null, dropped: [], displacedPlayerIds: [],
    starts: { value: 0.5, skaterGames: 0, goalieStarts: 0.5, confirmedStarts: 0, unknownPlayerIds: unknown ? [id] : [], ...(unknown ? { range: [-0.5, 0.5] as [number, number] } : {}) },
    categoryBreakdown: [{ ...category, ratio: false, multiplier: 1, before: 9, after: 9 + delta, delta, gain: null, sacrifice: null, components: null, opponent: null, coverage: "known", reason: null }] }] }));
  const snapshot = { id: "s", context: workspace.context, rules: { ...workspace.rules, scoring: { mode: "categories", weights: {}, categories: [category] } }, games: [], players, roster: [], lockedAssignments: [], forecasts: [], realized: {}, opponent: null, evidence: {} } as PlanningSnapshot;
  return { category, rebuild, props: { players, rosterIds: new Set<string>(), snapshot, intent: workspace.intent, fits: [], manual: true, select: vi.fn(), add: vi.fn(), markAvailable: vi.fn(), categoryFocus: category } };
}
it("ranks sure category gains first, never an uncertain one, and says Hold is still best when that's all there is (TJ #434)", () => {
  const cards = () => screen.getAllByRole("article").map(card => [card.getAttribute("data-rso-candidate-id"), card.getAttribute("data-ranked")]);
  const hold = () => screen.queryByText("Hold is still the best choice for SV. Some goalies' chances of starting aren't known yet, so no swap we compared is a sure gain.");
  const mixed = goalieLeague([["worse", -5, false], ["maybe", 60, true], ["sure", 10, false]]);
  fixture.candidates = mixed.rebuild();
  render(<CandidateBrowser {...mixed.props} />);
  expect(cards()).toEqual([["sure", "true"], ["maybe", "false"], ["worse", "false"]]);
  expect(hold()).toBeNull();
  cleanup();
  const unsure = goalieLeague([["worse", -5, false], ["maybe", 60, true]]);
  fixture.candidates = unsure.rebuild();
  render(<CandidateBrowser {...unsure.props} />);
  expect(cards().every(([, ranked]) => ranked === "false")).toBe(true);
  expect(hold()).toBeTruthy();
  expect(screen.queryByText(/^No swap we compared improves/)).toBeNull();
});
it("doesn't re-render the page forever with unknown goalie chances, while a protect edit rebuilds the comparisons (TJ #344)", () => {
  const seen = vi.fn(), { rebuild, props } = goalieLeague([["maybe", 60, true], ["sure", 10, false]]);
  fixture.candidates = rebuild();
  let renders = 0;
  const Page = () => { renders++; const [, setCompared] = useState<CandidateComparison[]>([]), report = useCallback((rows: CandidateComparison[]) => { if (seen.mock.calls.length < 20) { seen(rows); setCompared(rows); } }, []);
    return <CandidateBrowser {...props} onCompared={report} />; };
  const view = render(<Page />);
  expect(seen).toHaveBeenCalledTimes(1);
  fixture.retained = true;
  view.rerender(<Page />); view.rerender(<Page />);
  expect(seen).toHaveBeenCalledTimes(1);
  // The new comparisons settle: one more report, then quiet.
  fixture.retained = false; fixture.candidates = rebuild();
  view.rerender(<Page />);
  expect(seen).toHaveBeenCalledTimes(2);
  expect(renders).toBeLessThan(10);
});
it("doesn't say no swap helps when the change isn't known (blank goalie lines, or a missing skater projection)", () => {
  const { rebuild, props } = goalieLeague([["maybe", 60, true], ["worse", -5, false]]);
  const blank = (rows: CandidateComparison[], starts: boolean) => rows.map(row => row.playerId !== "maybe" ? row : { ...row, plans: row.plans.map(plan => ({ ...plan, ...(starts ? {} : { starts: undefined }),
    categoryBreakdown: plan.categoryBreakdown!.map(item => ({ ...item, after: null, delta: null, coverage: "incomplete" as const })) })) });
  fixture.candidates = blank(rebuild(), true);
  render(<CandidateBrowser {...props} />);
  expect(screen.getByText(/^Hold is still the best choice for SV\./)).toBeTruthy();
  expect(screen.queryByText(/^No swap we compared improves/)).toBeNull();
  expect(screen.getByText(/^Uncertain: the change for SV isn't known, because a goalie's start chance isn't\./)).toBeTruthy();
  cleanup();
  fixture.candidates = blank(rebuild(), false);
  render(<CandidateBrowser {...props} />);
  expect(screen.getByText("The change in SV isn't known for 1 player we compared, and no other swap improves it.")).toBeTruthy();
  expect(screen.queryByText(/^No swap we compared improves/)).toBeNull();
});
