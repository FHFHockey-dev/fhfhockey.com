import type React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("contexts/AuthProviderContext", () => { const user = { id: "user-1" }; return { useAuth: () => ({ user }) }; });
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession } } }));

import { buildPositionTiers } from "../../../lib/draftDashboard/positionalTiers";
import RealSuggestedPicks from "../../../components/DraftDashboard/SuggestedPicks";
import { draftProRecommendationsInputSchema } from "../../../lib/draft-pro/recommendationsContract";

function player(playerId: number, name: string, position: string, points: number) {
  return {
    playerId,
    fullName: name,
    displayTeam: "TST",
    displayPosition: position,
    eligiblePositions: position.split(","),
    combinedStats: {},
    fantasyPoints: {
      projected: points,
      actual: null,
      diffPercentage: null,
      projectedPerGame: null,
      actualPerGame: null
    },
    yahooAvgPick: playerId
  } as any;
}

// The dashboard always supplies VORP metrics; a player without one has an
// unknown value and is not suggested (audit W2-5 §4.2). Tests that do not care
// about values get metrics equal to projected points.
function metricsFor(players: any[]) {
  return new Map(players.map((candidate) => {
    const value = candidate.fantasyPoints?.projected ?? null;
    return [String(candidate.playerId), { value, vorp: value, vbd: value, vona: 0, vols: 0, scarcity: null, bestPos: "", eligible: [] }];
  }));
}
function SuggestedPicks(props: React.ComponentProps<typeof RealSuggestedPicks>) {
  return <RealSuggestedPicks {...props} vorpMetrics={props.vorpMetrics ?? (metricsFor(props.players) as any)} />;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SuggestedPicks grouped-forward presentation", () => {
  it("keeps every suggestion in the swipe track and reveals keyboard selection", () => {
    const selectPlayer = vi.fn();
    render(<SuggestedPicks onSelectPlayer={selectPlayer} players={Array.from({ length: 8 }, (_, i) => player(i + 1, `Page Player ${i + 1}`, "C", 100 - i))} currentPick={1} teamCount={12} canDraft onDraftPlayer={vi.fn()} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    for (let i = 0; i < 5; i++) fireEvent.keyDown(screen.getByRole("list"), { key: "ArrowRight" });
    expect(selectPlayer).toHaveBeenLastCalledWith("5");
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    expect(screen.getByText("#8")).toBeTruthy();
  });
  it("replaces stale split filters with FWD and filters cards by that contract", async () => {
    window.localStorage.setItem(
      "suggested.posFilterMulti",
      JSON.stringify(["C"])
    );
    const players = [
      player(1, "Multi Forward", "C,LW", 100),
      player(2, "Defense Player", "D", 80)
    ];

    render(
      <SuggestedPicks
        players={players}
        currentPick={1}
        teamCount={1}
        forwardGrouping="fwd"
        rosterProgress={[
          { pos: "FWD", filled: 0, total: 3 },
          { pos: "D", filled: 0, total: 1 }
        ]}
      />
    );

    const positionSelect = screen.getByRole("combobox", {
      name: "Filter by position"
    }) as HTMLSelectElement;
    const options = Array.from(positionSelect.options).map((option) => option.value);
    expect(options).toContain("FWD");
    expect(options).not.toContain("C");
    expect(options).not.toContain("LW");
    expect(screen.getAllByText("FWD").length).toBeGreaterThan(0);

    await waitFor(() =>
      expect(window.localStorage.getItem("suggested.posFilterMulti")).toBe("[]")
    );

    fireEvent.click(screen.getByRole("button", { name: "FWD 0 of 3" }));
    expect(screen.getByTitle("Multi Forward")).toBeTruthy();
    expect(screen.queryByText("Defense Player")).toBeNull();
  });

  it("defaults to the base-score rank (VORP, availability shown separately) and exposes working draft/compare actions", () => {
    const players = [
      { ...player(1, "Urgent Player", "C", 100), yahooAvgPick: 2 },
      { ...player(2, "Later Player", "D", 90), yahooAvgPick: 100 }
    ];
    const metrics = new Map([
      ["1", { vbd: 10, vorp: 10, vona: 0 } as any],
      ["2", { vbd: 11, vorp: 11, vona: 0 } as any]
    ]);
    const onDraftPlayer = vi.fn();
    const onComparePlayer = vi.fn();
    render(
      <SuggestedPicks
        players={players}
        vorpMetrics={metrics}
        currentPick={1}
        nextPickNumber={10}
        selectionHorizon={{ currentPick: 1, targetPick: 10, opposingPicks: 9 }}
        teamCount={1}
        onDraftPlayer={onDraftPlayer}
        onComparePlayer={onComparePlayer}
      />
    );

    expect(
      (screen.getByRole("combobox", { name: "Sort suggested picks" }) as HTMLSelectElement)
        .value
    ).toBe("rank");
    // Decision 76: availability no longer boosts the free score, so the
    // higher-VORP Later Player ranks first; Urgent Player's availability is
    // still shown on its own.
    expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain(
      "Later Player"
    );
    // The card shows first initial + last name; the title keeps the full name.
    expect(screen.getAllByRole("listitem")[1].textContent).toContain("U. Player");
    expect(screen.getAllByText("Est. AVL%")).toHaveLength(2);
    expect(screen.getAllByTitle("Estimated probability of remaining available at your next pick")[0].textContent).toContain("%");
    expect(screen.queryByText(/Gone by next pick/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Draft Urgent Player" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Add Urgent Player to comparison"
      })
    );
    expect(onDraftPlayer).toHaveBeenCalledWith("1");
    expect(onComparePlayer).toHaveBeenCalledWith("1");
  });

  it("renders an honest empty state when no available players remain", () => {
    render(<SuggestedPicks players={[]} currentPick={1} teamCount={1} />);
    expect(screen.getByText("No matching available players")).toBeTruthy();
  });

  it("connects disclosure buttons to the content they control", () => {
    render(<SuggestedPicks players={[]} currentPick={1} teamCount={1} />);
    const advanced = screen.getByRole("button", { name: "Advanced" });
    expect(advanced.getAttribute("aria-controls")).toBe(
      "suggested-picks-advanced-controls",
    );
    fireEvent.click(advanced);
    expect(
      screen.getByRole("button", { name: "Hide cards" }).getAttribute(
        "aria-controls",
      ),
    ).toBe("suggested-picks-cards");
    fireEvent.click(screen.getByRole("button", { name: "Hide cards" }));
    expect(document.getElementById("suggested-picks-cards")?.hidden).toBe(true);
  });

  it("shows personal rank without changing it and locks Yahoo-mode drafting", () => {
    const onDraftPlayer = vi.fn();
    render(
      <SuggestedPicks
        players={[player(1, "Ranked Player", "C", 100)]}
        currentPick={1}
        teamCount={1}
        onDraftPlayer={onDraftPlayer}
        canDraft={false}
        personalRankByPlayerId={{ "1": 4 }}
      />
    );

    expect(screen.getAllByText("My Rank")).toHaveLength(2);
    expect(screen.getByText("4")).toBeTruthy();
    expect(
      Array.from(
        screen.getByRole<HTMLSelectElement>("combobox", {
          name: "Sort suggested picks"
        }).options
      ).map((option) => option.value)
    ).toContain("myRank");
    const draftButton = screen.getByRole("button", {
      name: "Draft Ranked Player"
    });
    expect((draftButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(draftButton);
    expect(onDraftPlayer).not.toHaveBeenCalled();
  });

  it("uses the authenticated Draft Pro rank order only when the capability is active", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [
      { candidate: { id: "2" }, recommendationScore: 20, globalVorp: 9, availabilityEstimate: .8, reasons: ["Roster need"] },
      { candidate: { id: "1" }, recommendationScore: 10, globalVorp: 10, availabilityEstimate: .7, reasons: ["Standard"] },
    ] }) }));
    const players = [player(1, "First Player", "C", 100), player(2, "Roster Fit", "D", 90)];
    const metrics = new Map([["1", { vbd: 10, vorp: 10, vona: 0 } as any], ["2", { vbd: 9, vorp: 9, vona: 0 } as any]]);
    render(<SuggestedPicks players={players} vorpMetrics={metrics} currentPick={1} teamCount={1} draftProEligible needWeightEnabled categoryWeights={{ GOALS: 1 }} onNeedWeightEnabledChange={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain("Roster Fit"));
  });

  it("enables imported roster-aware recommendations without uploading projections", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { authorized: true } }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<SuggestedPicks players={[player(1, "Local Player", "C", 100)]} currentPick={1} teamCount={1} draftProEligible recommendationDataOrigin="local_csv" />);
    expect(screen.queryByText(/Save the import to your account first/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect((screen.getByRole("checkbox", { name: "Boost roster gaps" }) as HTMLInputElement).disabled).toBe(false);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ dataOrigin: "local_csv", authorizeOnly: true });
    expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain("Local Player");
  });

  it("serializes filtered skater and goalie candidates within the endpoint's output bound", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<SuggestedPicks players={[player(1, "Skater", "C", 100), player(2, "Goalie", "G", 90)]} currentPick={1} teamCount={1} draftProEligible />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body);
    expect(draftProRecommendationsInputSchema.parse(request)).toEqual(request);
    expect(request.limit).toBe(100);
    expect(request.candidates.map((candidate: { role: string }) => candidate.role).sort()).toEqual(["goalie", "skater"]);
  });

  it("does not request paid analysis for an empty filtered player pool", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SuggestedPicks players={[]} currentPick={1} teamCount={1} draftProEligible />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exposes ordinary and schedule-fit DUST sorting only when DUST is available", () => {
    const onDustSortChange = vi.fn();
    const { rerender } = render(<SuggestedPicks players={[player(1, "Player", "C", 100)]} currentPick={1} teamCount={1} dustSort="ordinary" onDustSortChange={onDustSortChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect((screen.getByRole("combobox", { name: "DUST sort" }) as HTMLSelectElement).disabled).toBe(true);
    rerender(<SuggestedPicks players={[player(1, "Player", "C", 100)]} currentPick={1} teamCount={1} canUseProDust dustSort="ordinary" onDustSortChange={onDustSortChange} />);
    fireEvent.change(screen.getByRole("combobox", { name: "DUST sort" }), { target: { value: "schedule_fit" } });
    expect(onDustSortChange).toHaveBeenCalledWith("schedule_fit");
  });

  it("orders visible candidates by active games, then value, for schedule-fit DUST", () => {
    const players = [player(1, "Higher Value", "C", 100), player(2, "More Active Games", "G", 90)];
    const metrics = new Map([["1", { vbd: 10, vorp: 10, vona: 0 } as any], ["2", { vbd: 9, vorp: 9, vona: 0 } as any]]);
    const dustInsights = new Map([["1", { activeGamesAdded: 2, marginalDustGames: 1, candidateScheduledGames: 8, dustRate: .1, risk: "moderate" } as any], ["2", { activeGamesAdded: 5, marginalDustGames: 1, candidateScheduledGames: 8, dustRate: .1, risk: "moderate" } as any]]);
    render(<SuggestedPicks players={players} vorpMetrics={metrics} currentPick={1} teamCount={1} dustInsights={dustInsights} dustSort="schedule_fit" canUseProDust />);
    expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain("More Active Games");
  });

  it("keeps ordinary base-score ranking while schedule-fit DUST insights are unavailable", () => {
    const players = [
      { ...player(1, "Urgent Player", "C", 90), yahooAvgPick: 2 },
      { ...player(2, "Higher Value", "C", 100), yahooAvgPick: 100 },
    ];
    const metrics = new Map([["1", { value: 90, vbd: 9, vorp: 9, vona: 0 } as any], ["2", { value: 100, vbd: 10, vorp: 10, vona: 0 } as any]]);
    render(<SuggestedPicks players={players} vorpMetrics={metrics} currentPick={1} nextPickNumber={10}
        selectionHorizon={{ currentPick: 1, targetPick: 10, opposingPicks: 9 }} teamCount={1} dustInsights={new Map()} dustSort="schedule_fit" canUseProDust />);
    // Ordinary ranking is the base score (VORP): no availability boost.
    expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain("Higher Value");
  });

  it("labels weekly DUST lineup analysis as unavailable", () => {
    const onDustLineupModeChange = vi.fn();
    render(<SuggestedPicks players={[player(1, "Player", "C", 100)]} currentPick={1} teamCount={1} canUseProDust dustLineupMode="daily" onDustLineupModeChange={onDustLineupModeChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    fireEvent.change(screen.getByRole("combobox", { name: "DUST lineup mode" }), { target: { value: "weekly" } });
    expect(onDustLineupModeChange).toHaveBeenCalledWith("weekly");
    expect(screen.getByRole("option", { name: "Weekly lock (unavailable)" })).toBeTruthy();
  });

  it("surfaces a schedule-fit player outside the ordinary recommendation output", () => {
    const players = Array.from({ length: 201 }, (_, index) => player(index + 1, `Player ${index + 1}`, index === 200 ? "G" : "C", 300 - index));
    const metrics = new Map(players.map((candidate, index) => [String(candidate.playerId), { vbd: 300 - index, vorp: 300 - index, vona: 0 } as any]));
    const dustInsights = new Map([["201", { activeGamesAdded: 9, marginalDustGames: 0, candidateScheduledGames: 8, dustRate: 0, risk: "low" } as any]]);
    render(<SuggestedPicks players={players} vorpMetrics={metrics} currentPick={1} teamCount={1} dustInsights={dustInsights} dustSort="schedule_fit" canUseProDust />);
    expect(screen.getAllByRole("listitem")[0].getAttribute("title")).toContain("Player 201");
  });

  it("sends a goalie-only filtered request through the shared contract", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<SuggestedPicks players={[player(1, "Goalie", "G", 90)]} currentPick={1} teamCount={1} draftProEligible />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = draftProRecommendationsInputSchema.parse(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body));
    expect(request.candidates).toHaveLength(1);
    expect(request.candidates[0]?.role).toBe("goalie");
  });

  it("sends more than 200 filtered candidates without dropping later positions", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    const players = Array.from({ length: 201 }, (_, index) => player(index + 1, `Player ${index + 1}`, index === 200 ? "G" : "C", 100 - index));
    render(<SuggestedPicks players={players} currentPick={1} teamCount={1} draftProEligible />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const request = draftProRecommendationsInputSchema.parse(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body));
    expect(request.candidates).toHaveLength(201);
    expect(request.candidates.at(-1)?.role).toBe("goalie");
  });
});


describe("Suggested Picks tier view", () => {
  const players = [100, 99, 98, 50, 49, 48].map((points, i) => player(i + 1, `Tier Player ${i + 1}`, "D", points));
  const tiers = [buildPositionTiers("D", players.map(p => ({ id: String(p.playerId), name: p.fullName, value: p.fantasyPoints.projected, adp: p.yahooAvgPick })))];
  it("offers an accessible Pro tab without changing the free Picks view", () => {
    render(<SuggestedPicks players={players} currentPick={1} teamCount={12} />);
    const picks = screen.getByRole("tab", { name: "Picks" });
    fireEvent.keyDown(picks, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Tiers · Pro" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("link", { name: "View existing Draft Pro access" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Sort suggested picks" })).toBeNull();
    fireEvent.click(picks);
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });
  it("shows stable tiers, explanations, player actions and live-draft restrictions", () => {
    const draft = vi.fn(), select = vi.fn();
    const props = { players, currentPick: 1, teamCount: 12, draftProEligible: true, tierPositions: tiers, tierContextReady: true, onClock: true, selectionHorizon: { currentPick: 1, targetPick: 24, opposingPicks: 22 }, rosterProgress: [{ pos: "D", filled: 0, total: 4 }], onDraftPlayer: draft, onSelectPlayer: select };
    const view = render(<SuggestedPicks {...props} />);
    const orderBefore = screen.getAllByRole("listitem").map(card => card.getAttribute("data-player-id"));
    fireEvent.click(screen.getByRole("button", { name: "Explore positional tiers for Tier Player 1: D · Tier 1" }));
    expect(select).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Tiers · Pro" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Picks" }));
    expect(screen.getAllByRole("listitem").map(card => card.getAttribute("data-player-id"))).toEqual(orderBefore);
    fireEvent.click(screen.getByRole("tab", { name: "Tiers · Pro" }));
    expect(screen.getByText("How tiers and advice work")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "D · Tier 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tier Player 1" }));
    expect(select).toHaveBeenCalledWith("1");
    fireEvent.click(screen.getByRole("button", { name: "Draft Tier Player 1" }));
    expect(draft).toHaveBeenCalledWith("1");
    view.rerender(<SuggestedPicks {...props} players={players.slice(1)} canDraft={false} />);
    expect(screen.getByRole("heading", { name: "D · Tier 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft Tier Player 2" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Drafted / keeper")).toBeTruthy();
  });
  it("retains ordinary Picks after a tier calculation failure", () => {
    render(<SuggestedPicks players={players} currentPick={1} teamCount={12} draftProEligible tierError="Tier computation failed" />);
    fireEvent.click(screen.getByRole("tab", { name: "Tiers · Pro" }));
    expect(screen.getByText("Tier computation failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Picks" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });
});
