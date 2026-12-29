import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CandidateCard from "./CandidateCard";
import type { CandidateDiagnostic, CandidatePlan } from "lib/rosterScheduleOptimizer/candidatePlanMetrics";
import type { PlanningPlayer } from "lib/rosterScheduleOptimizer/planningTypes";
import { defaultWorkspace } from "lib/rosterScheduleOptimizer/workspace";

afterEach(cleanup);
const player: PlanningPlayer = { id: "add", nhlId: null, name: "Available Wing", teamAbbreviation: "CAR", eligiblePositions: ["RW"],
  playerClass: "skater", availability: "waivers", ownership: null, canDrop: true, holdValue: null, reserveEligibility: [] };
const plan: CandidatePlan = { objective: "outcome", netAGP: 1, netPoints: 4,
  steps: [{ id: "swap", type: "add", playerId: "add", dropPlayerId: "drop", at: "2026-10-13T12:00:00Z", effectiveAt: "2026-10-14T12:00:00Z", conditional: true, dependsOn: [] }],
  dropped: [{ playerId: "drop", lostAGP: 1, lostPoints: 3 }], displacedPlayerIds: ["drop"] };
const props = { player, plan, rank: 1, snapshot: null, categories: false, excluded: false, manual: false,
  details: () => "Lost active contribution: 1 AGP, 3 points.", select: vi.fn(), add: vi.fn(),
  selectPlan: vi.fn(), canSelectPlan: true, markAvailable: vi.fn() };

const swap = { name: "Use this swap: add Available Wing, drop drop" };

describe("complete acquisition card presentation", () => {
  it("shows a free agent's game and projection beyond the first week of the range", () => {
    const workspace = defaultWorkspace(new Date("2026-10-13T12:00:00Z"));
    const game = { id: "late", date: "2026-10-25", startsAt: "2026-10-25T19:00:00Z", teamAbbreviation: "CAR", opponent: "OTT", home: true, status: "scheduled" as const };
    const snapshot = { ...workspace, context: { ...workspace.context, startDate: "2026-10-13", endDate: game.date },
      id: "range", players: [player], games: [game], forecasts: [], lockedAssignments: [], evidence: {}, opponent: null, realized: {} };
    render(<CandidateCard {...props} snapshot={snapshot} projection={{ total: 4, knownGames: 1, games: [{ game, points: { expected: 4, ifStarts: null } }] }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show remaining 6 days" }));
    const last = screen.getByLabelText("Sun, Oct 25: vs OTT");
    expect(last.textContent).toContain("Sun 25");
    expect(last.contains(screen.getByLabelText("Expected fantasy points: 4.0"))).toBe(true);
  });

  it("boxes game days only, leaves off days bare, marks unknown days and drops unknown game points (TJ 2026-12-06)", () => {
    const workspace = defaultWorkspace(new Date("2026-10-13T12:00:00Z"));
    const game = { id: "away", date: "2026-10-14", startsAt: "2026-10-14T23:00:00Z", teamAbbreviation: "CAR", opponent: "OTT", home: false, status: "scheduled" as const };
    const schedule = { source: "test", asOf: null, completeness: "complete" as const, seasonId: null, limitations: [] };
    const snapshot = { ...workspace, context: { ...workspace.context, startDate: "2026-10-13", endDate: "2026-10-14" },
      id: "range", players: [player], games: [game], forecasts: [], lockedAssignments: [], evidence: { schedule }, opponent: null, realized: {} };
    const projection = { total: null, knownGames: 0, games: [{ game, points: { expected: null, ifStarts: null } }] };
    const view = render(<CandidateCard {...props} snapshot={snapshot} projection={projection} />);
    const off = screen.getByLabelText("Tue, Oct 13: no game"), on = screen.getByLabelText("Wed, Oct 14: at OTT");
    expect(off.textContent).toBe("Tue");
    expect(off.hasAttribute("data-game")).toBe(false);
    expect(on.getAttribute("data-game")).toBe("true");
    expect(on.textContent).toBe("WedA");
    expect(within(on).queryByLabelText(/fantasy points/)).toBeNull();
    view.rerender(<CandidateCard {...props} snapshot={{ ...snapshot, evidence: {} }} projection={projection} />);
    expect(screen.getByLabelText("Tue, Oct 13: schedule unknown").textContent).toBe("Tue?");
    // With no known day at all, the card says so once instead of a "?" on every day.
    view.rerender(<CandidateCard {...props} snapshot={{ ...snapshot, evidence: {} }} projection={undefined} />);
    const cells = screen.getByRole("group", { name: `${player.name} NHL schedule` });
    expect(cells.textContent).toBe("Schedule not loaded yet");
    expect(screen.queryByLabelText(/schedule unknown/)).toBeNull();
  });

  it("shows the range subtotal for reserve games with an issued conditional line", () => {
    const game = { id: "reserve", date: "2026-10-25", startsAt: "2026-10-25T19:00:00Z", teamAbbreviation: "CAR", opponent: "OTT", home: true, status: "scheduled" as const };
    render(<CandidateCard {...props} plan={undefined} projection={{ total: null, knownGames: 0,
      games: [{ game, points: { expected: null, ifDresses: 2.4, ifStarts: null } }] }} />);
    const range = screen.getByLabelText("Projected fantasy points for the range");
    expect(range.textContent).toContain("2.4FP if dressed");
    expect(range.textContent).not.toContain("Projected FP");
  });

  it("hides an unknown projection instead of showing \"FP —\" (TJ 2026-12-19)", () => {
    const view = render(<CandidateCard {...props} plan={undefined} projection={{ total: null, knownGames: 0, games: [] }} />);
    expect(screen.queryByLabelText("Projected fantasy points for the range")).toBeNull();
    expect(view.container.textContent).not.toContain("—FP");
  });

  it("previews the exact compared steps of a conditional swap without a recheck line (TJ 2026-12-06)", () => {
    render(<CandidateCard {...props} />);
    expect(screen.queryByText(/Recheck/)).toBeNull();
    expect(screen.getByText("DROP")).toBeTruthy();
    expect(screen.getByText("Waivers")).toBeTruthy();
    expect(screen.getByText("+4")).toBeTruthy();
    expect(screen.getByText("+1 active game, +4 projected points")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", swap));
    expect(props.selectPlan).toHaveBeenLastCalledWith(plan.steps);
  });
  it("shows a swap ranked under an unknown add allowance, but keeps it unusable until the adds are set (F-24)", () => {
    const { rerender } = render(<CandidateCard {...props} plan={{ ...plan, budgetVerified: false }} />);
    const button = screen.getByRole("button", swap) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const note = screen.getByText("Adds left for these dates are unknown. Set them in League rules to use this swap.");
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    expect(screen.getByText("+4")).toBeTruthy();
    // The panel's own gate already explains a disabled selection: no repeated card note then.
    rerender(<CandidateCard {...props} plan={{ ...plan, budgetVerified: false }} canSelectPlan={false} selectPlanReasonId="gate" />);
    expect(screen.queryByText(/Adds left for these dates are unknown/)).toBeNull();
    expect(screen.getByRole("button", swap).getAttribute("aria-describedby")).toBe("gate");
  });

  it("shows no recheck line on a free agent's conditional add either (TJ 2026-12-06)", () => {
    render(<CandidateCard {...props} player={{ ...player, availability: "free_agent" }} />);
    expect(screen.queryByText(/Recheck/)).toBeNull();
  });
  it("shows the dropped player's ownership and what the swap gives up, and labels a known-part Net Pts partial (TJ 2026-11-23)", () => {
    const dropped: PlanningPlayer = { ...player, id: "drop", name: "Rostered Center", ownership: 23 };
    const { rerender } = render(<CandidateCard {...props} players={[player, dropped]} />);
    expect(screen.getByText("Ownership 23% · loses 3 pts · 1 AGP")).toBeTruthy();
    expect(screen.queryByText("partial")).toBeNull();
    rerender(<CandidateCard {...props} players={[player, dropped]} pointsPartial plan={{ ...plan, dropped: [{ playerId: "drop", lostAGP: null, lostPoints: null }] }} />);
    expect(screen.getByText("Ownership 23% · points impact unknown · AGP impact unknown")).toBeTruthy();
    expect(screen.getByText("partial")).toBeTruthy();
  });
  it("describes the dropped player from the supplied player pool", () => {
    const dropped: PlanningPlayer = { ...player, id: "drop", name: "Rostered Center", teamAbbreviation: "BOS", eligiblePositions: ["C"] };
    render(<CandidateCard {...props} players={[player, dropped]} />);
    expect(screen.getByRole("button", { name: "Rostered Center" })).toBeTruthy();
    expect(screen.getByText("BOS · C")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use this swap: add Available Wing, drop Rostered Center" })).toBeTruthy();
  });
  it("shows both nets on a swap, the goal's larger (blueprint D4), and with no plan only the metric that ranks it (TJ 2026-12-06)", () => {
    const shown = (view: ReturnType<typeof render>) => Array.from(view.container.querySelectorAll("[data-shown]")).map(node => node.getAttribute("data-metric"));
    const lead = (view: ReturnType<typeof render>) => Array.from(view.container.querySelectorAll("[data-lead]")).map(node => node.getAttribute("data-metric"));
    const projection = { total: 6.5, knownGames: 0, games: [] };
    const view = render(<CandidateCard {...props} projection={projection} emphasis="games" />);
    expect(screen.getByLabelText("Net plan comparison").parentElement!.getAttribute("data-emphasis")).toBe("games");
    expect(shown(view)).toEqual(["points", "games"]);
    expect(lead(view)).toEqual(["games"]);
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="points" />);
    expect(lead(view)).toEqual(["points"]);
    // The list's sort is not the goal.
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="points" goal="games" />);
    expect(lead(view)).toEqual(["games"]);
    // Unknown Net Pts is labelled, beside a known Net AGP.
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="points" plan={{ ...plan, netPoints: null }} />);
    expect(shown(view)).toEqual(["points", "games"]);
    expect(screen.getByLabelText("Net plan comparison").textContent).toBe("unknownNet Pts+1Net AGP");
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="games" plan={undefined} />);
    expect(shown(view)).toEqual(["projection"]);
    // With no plan, "By more starts" shows the upcoming-games count when it is known (TJ 2026-12-19); points keeps FP.
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="games" plan={undefined} upcomingGames={1} />);
    expect(shown(view)).toEqual(["starts"]);
    expect(view.container.querySelector("[data-metric=starts]")!.textContent).toBe("1Starts");
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="points" plan={undefined} upcomingGames={1} />);
    expect(shown(view)).toEqual(["projection"]);
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="games" plan={undefined} upcomingGames={2} player={{ ...player, playerClass: "goalie", eligiblePositions: ["G"] }} />);
    expect(view.container.querySelector("[data-metric=starts]")!.textContent).toBe("2Games");
    // A category league is always ordered by starts, whatever the (hidden) sort says.
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="points" categories plan={undefined} upcomingGames={1} />);
    expect(shown(view)).toEqual(["starts"]);
    view.rerender(<CandidateCard {...props} projection={projection} emphasis="games" />);
    expect(screen.getByLabelText("Net plan comparison").textContent).toBe("+4Net Pts+1Net AGP");
  });
  it("keeps Mark available in the card's ⋯ menu and the upcoming-games count for screen readers only (TJ 2026-12-06)", () => {
    const markAvailable = vi.fn();
    render(<CandidateCard {...props} manual markAvailable={markAvailable} rank={null} plan={undefined} upcomingGames={2} player={{ ...player, availability: "unknown" }} />);
    const menu = screen.getByLabelText(`More actions for ${player.name}`).closest("details")!;
    fireEvent.click(within(menu).getByRole("button", { name: "Mark available" }));
    expect(markAvailable).toHaveBeenCalledTimes(1);
    expect(screen.getByText("2 upcoming games").className).toMatch(/srOnly/);
  });
  it("omits an unranked ordinal, metrics and diagnostic prose for a discovery row", () => {
    render(<CandidateCard {...props} rank={null} plan={undefined} upcomingGames={3} />);
    expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
    expect(screen.queryByLabelText("Net plan comparison")).toBeNull();
    expect(screen.getByText("3 upcoming games")).toBeTruthy();
    expect(screen.queryByText(/unavailable/)).toBeNull();
  });
  it.each(["filtered", "not_selected", "no_proposals", "rejected", "partial"] as const)("offers comparison only for %s outside the automatic set", status => {
    const diagnostic: CandidateDiagnostic = { playerId: player.id, status, stopReason: "exhausted", generated: 3, skipped: 1,
      evaluated: 2, illegal: 2, unverifiedBudget: 0, retained: 0, reasons: ["Drop conflicts with locked assignment for drop."] };
    const selectPlan = vi.fn(), add = vi.fn(), compare = vi.fn();
    render(<CandidateCard {...props} rank={null} plan={undefined} diagnostic={diagnostic} selectPlan={selectPlan} add={add} compare={compare} />);
    const request = screen.queryByRole("button", { name: "Compare this player" });
    expect(Boolean(request)).toBe(status === "not_selected");
    if (request) { fireEvent.click(request); expect(compare).toHaveBeenCalledExactlyOnceWith(player.id); }
    expect(screen.queryByText(/Generated 3 options/)).toBeNull();
    expect(screen.queryAllByLabelText(/^Result /)).toHaveLength(0);
    expect(selectPlan).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });
  it("shows a dash with a tooltip instead of zero for missing numbers and disables unsupported drop advice", () => {
    render(<CandidateCard {...props} plan={{ ...plan, netPoints: null }} />);
    const dash = screen.getByText("unknown", { selector: "strong" });
    expect(dash.getAttribute("title")).toBe("Not enough projection data yet");
    expect(screen.queryByText(/unavailable/)).toBeNull();
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows only a Hot or Cold form chip", () => {
    render(<CandidateCard {...props} player={{ ...player, form: { label: "Scoring cold", games: 5, points: 0, includedInForecast: null } }} />);
    expect(screen.getByText("Cold")).toBeTruthy();
    expect(screen.queryByText(/forecast inclusion/)).toBeNull();
  });
  it("allows a category drop plan without a points utility", () => {
    const selectPlan = vi.fn();
    render(<CandidateCard {...props} categories plan={{ ...plan, netPoints: null, categoryComparisonVerified: true }} selectPlan={selectPlan} />);
    fireEvent.click(screen.getByRole("button", swap));
    expect(selectPlan).toHaveBeenCalledWith(plan.steps);
  });
  it("allows an explicitly verified zero-AGP category comparison for manager choice", () => {
    const selectPlan = vi.fn();
    render(<CandidateCard {...props} categories plan={{ ...plan, netAGP: 0, netPoints: null,
      categoryComparisonVerified: true }} selectPlan={selectPlan} />);
    expect(selectPlan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", swap));
    expect(selectPlan).toHaveBeenCalledWith(plan.steps);
  });
  it.each([undefined, false])("withholds category selection without verified comparison (%s)", categoryComparisonVerified => {
    const selectPlan = vi.fn();
    render(<CandidateCard {...props} categories plan={{ ...plan, netAGP: 0, netPoints: null,
      categoryComparisonVerified }} selectPlan={selectPlan} />);
    fireEvent.click(screen.getByRole("button", swap));
    expect(selectPlan).not.toHaveBeenCalled();
    expect(screen.getByText("No gain this week")).toBeTruthy();
  });
  it("retains AGP/points tradeoffs under the starts goal, and reserve prerequisites", () => {
    // Under the points goal the same swap loses to holding (TJ #308, below).
    render(<CandidateCard {...props} goal="games" plan={{ ...plan, netPoints: -3, steps: [
      { id: "reserve", type: "reserve", playerId: "injured", reservePosition: "IR", at: plan.steps[0].at, effectiveAt: plan.steps[0].at, conditional: false, dependsOn: [] },
      ...plan.steps,
    ] }} />);
    expect(screen.getByText("-3")).toBeTruthy();
    expect(screen.getByText("Move injured to IR first")).toBeTruthy();
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(false);
  });

  it("cautions on dropping a widely rostered or unknown-demand player, and notes an ownership tie-break (R7)", () => {
    const busy: PlanningPlayer = { ...player, id: "drop", name: "Rostered Center", ownership: 95 };
    const { unmount } = render(<CandidateCard {...props} players={[player, busy]} />);
    expect(screen.getByText("Widely rostered: 95% of Yahoo leagues. Others may claim him quickly if dropped.")).toBeTruthy();
    unmount();
    const { unmount: second } = render(<CandidateCard {...props} players={[player, { ...busy, ownership: null }]} />);
    expect(screen.getByText("Ownership unknown. Demand from other managers isn't checked.")).toBeTruthy();
    second();
    render(<CandidateCard {...props} players={[player, { ...busy, ownership: 0 }]} />);
    expect(screen.queryByText(/Widely rostered|Ownership unknown/)).toBeNull();
    cleanup();
    const low = { ...plan, droppedOwnership: 5 }, high = { ...plan, steps: [{ ...plan.steps[0], id: "swap-2", dropPlayerId: "other" }], droppedOwnership: 95 };
    render(<CandidateCard {...props} plan={low} comparison={{ playerId: "add", plans: [high, low], complete: true }} players={[player, { ...busy, ownership: 5 }]} />);
    expect(screen.getByText("Same projected result as other options. This one drops the less-rostered player.")).toBeTruthy();
  });

  it("keeps the compact layout: one box-score line, and reasons sharing the footer row with the action", () => {
    const { container } = render(<CandidateCard {...props} player={{ ...player, lastFive: { games: 5, stats: { GOALS: 2, POINTS: 2, SHOTS_ON_GOAL: 14 } } }} />);
    const card = container.querySelector("article")!, footer = card.querySelector('[class*="footer"]')!;
    expect(footer.querySelector('[class*="notes"]')?.textContent).toContain("+1 active game, +4 projected points");
    expect(footer.querySelector("button")?.textContent).toBe("Use this swap");
    expect(card.querySelectorAll('[class*="boxScore"]')).toHaveLength(1);
    // The box score leads the notes column beside the action (TJ 2026-11-23), so moves, schedule (when dated) and the
    // footer are the only body rows.
    expect(footer.querySelector('[class*="notes"] > [class*="boxScore"]:first-child')).not.toBeNull();
    expect([...card.querySelector('[class*="body"]')!.children].map(child => child.className.match(/(top|boxScore|footer)/)?.[1])).toEqual(["top", "footer"]);
  });

  it("shows last-5 box-score totals for a skater, unknowns as a dash", () => {
    render(<CandidateCard {...props} player={{ ...player, lastFive: { games: 5, stats: { GOALS: 2, ASSISTS: 3, POINTS: 5, SHOTS_ON_GOAL: 14, PP_POINTS: 1, HITS: null, BLOCKED_SHOTS: 4 } } }} />);
    const line = screen.getByLabelText("Last 5 games played: 2 G, 3 A, 5 PTS, 14 SOG, 1 PPP, — HIT, 4 BLK");
    expect(line.textContent).toBe("L5 GP2 G3 A5 PTS14 SOG1 PPP— HIT4 BLK");
    expect(line.getAttribute("title")).toBe("Totals over the last 5 games played");
  });

  it("shows a goalie's last games as W, GA, SV and pooled SV%, labelled by the games actually played", () => {
    render(<CandidateCard {...props} player={{ ...player, playerClass: "goalie", lastFive: { games: 3, stats: { WINS_GOALIE: 2, GOALS_AGAINST_GOALIE: 7, SAVES_GOALIE: 83, SHOTS_AGAINST_GOALIE: 90 } } }} />);
    expect(screen.getByLabelText("Last 3 games played: 2 W, 7 GA, 83 SV, .922 SV%")).toBeTruthy();
    expect(screen.getByText("L3 GP")).toBeTruthy();
  });

  it("omits the box score without recent games", () => {
    render(<CandidateCard {...props} />);
    expect(screen.queryByLabelText(/^Last \d+ games played/)).toBeNull();
  });

  it("shows one shared line/PP chip with tier colours and its date, dims stale ones and shows nothing when unknown", () => {
    const { unmount } = render(<CandidateCard {...props} player={{ ...player, deployment: { line: "L1", powerPlayUnit: 1, asOf: "2026-10-26", stale: false } }} />);
    const chip = screen.getByRole("img", { name: "Line 1, PP1. Lines as of Oct 26" });
    expect(chip.getAttribute("title")).toBe("Lines as of Oct 26");
    expect(chip.getAttribute("data-stale")).toBe("false");
    expect([...chip.children].map(part => [part.textContent, part.getAttribute("data-tier")])).toEqual([["L1", "1"], ["PP1", "1"]]);
    unmount();
    const { unmount: second } = render(<CandidateCard {...props} player={{ ...player, deployment: { line: "D2", powerPlayUnit: null, asOf: "2026-10-12", stale: true } }} />);
    // No power-play unit: no empty "PP–" badge (TJ 2026-12-19).
    const stale = screen.getByRole("img", { name: "Pair 2. Lines as of Oct 12 · may be out of date" });
    expect(stale.getAttribute("data-stale")).toBe("true");
    expect([...stale.children].map(part => [part.textContent, part.getAttribute("data-tier")])).toEqual([["D2", "2"]]);
    second();
    const { unmount: third } = render(<CandidateCard {...props} player={{ ...player, deployment: { line: null, powerPlayUnit: 2, asOf: "2026-10-26", stale: false } }} />);
    expect([...screen.getByRole("img", { name: /^Not on a line, PP2\./ }).children].map(part => [part.textContent, part.getAttribute("data-tier")])).toEqual([["L–", "0"], ["PP2", "3"]]);
    third();
    render(<CandidateCard {...props} />);
    expect(screen.queryByRole("img", { name: /Lines as of/ })).toBeNull();
    expect(screen.queryByTitle(/Lines as of/)).toBeNull();
  });

  it("lists the whole swap's per-category change on a category-league card (W12)", () => {
    const breakdown = [
      { key: "GOALS", direction: "higher" as const, ratio: false, before: 2, after: 4, delta: 2, gain: 3, sacrifice: 1, components: null, opponent: null, coverage: "known" as const, reason: null },
      { key: "SH%", direction: "higher" as const, ratio: true, before: 1 / 6, after: 0.5, delta: 1 / 3, gain: null, sacrifice: null,
        components: { numerator: { key: "GOALS", net: 2 }, denominator: { key: "SHOTS", net: -4 } }, opponent: null, coverage: "known" as const, reason: null },
      { key: "GAA", direction: "lower" as const, ratio: true, before: 4, after: 2.5, delta: -1.5, gain: null, sacrifice: null,
        components: { numerator: { key: "GOALS_AGAINST_GOALIE", net: -1 }, denominator: { key: "GOALIE_MINUTES", net: 0 } }, opponent: null, coverage: "known" as const, reason: null },
      { key: "SHOTS", direction: "higher" as const, ratio: false, before: null, after: null, delta: null, gain: null, sacrifice: null, components: null, opponent: null, coverage: "incomplete" as const, reason: "missing projection" },
    ];
    render(<CandidateCard {...props} categories plan={{ ...plan, categoryBreakdown: breakdown.map(row => ({ ...row, multiplier: row.key === "GAA" ? 60 : 1 })) }} />);
    expect(screen.getByText("G +2 (+3 / −1)")).toBeTruthy();
    expect(screen.getByText("SH% +33.3 pts")).toBeTruthy();
    expect(screen.getByText("GAA -1.50")).toBeTruthy();
    expect(screen.getByText("SOG not known yet")).toBeTruthy();
  });
});

describe("injured free agents (TJ, 2026-11-16)", () => {
  const zero: CandidatePlan = { ...plan, netAGP: 0, netPoints: 0 };
  it("shows an Out free agent's week greyed and not counted, in place of the gain line", () => {
    const out = { ...player, injury: { status: "O", label: "Out", note: null } };
    const { container } = render(<CandidateCard {...props} plan={zero} player={out} injuredWeek={{ games: 4, points: 13.2, basis: "line" }} />);
    expect(container.querySelector("article")!.getAttribute("data-injury")).toBe("out");
    expect(screen.getByText("not counted")).toBeTruthy();
    expect(screen.getByText("13.2").tagName).toBe("S");
    expect(screen.getByText(/Injured · not counted while he's listed Out: 13\.2 projected points this week\. It counts again once he's cleared\./)).toBeTruthy();
    expect(screen.queryByText("No gain this week")).toBeNull();
  });
  it.each([false, true])("never offers an Out free agent's swap as the recommendation (categories: %s)", categories => {
    const out = { ...player, injury: { status: "IR", label: "Injured Reserve", note: null } };
    render(<CandidateCard {...props} categories={categories} plan={{ ...plan, categoryComparisonVerified: true }} player={out} />);
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(true);
  });
  it("keeps a day-to-day free agent's counted gain, with a caution tag", () => {
    render(<CandidateCard {...props} player={{ ...player, injury: { status: "DTD", label: "Day-to-Day", note: null } }} />);
    expect(screen.getByText("DTD").getAttribute("title")).toBe("Day-to-Day: still counted. Check his status before adding.");
    expect(screen.getByText("+1 active game, +4 projected points")).toBeTruthy();
    expect(screen.queryByText("not counted")).toBeNull();
  });
});

/** RSO correctness 2 (TJ #308): a swap that loses to holding on the goal is reference only. */
describe("swaps against holding the roster", () => {
  const show = (over: Partial<CandidatePlan>, extra: Record<string, unknown> = {}) => {
    cleanup();
    render(<CandidateCard {...props} {...extra} plan={{ ...plan, ...over }} />);
    const card = screen.getByRole("article"), button = screen.getByRole("button", swap) as HTMLButtonElement;
    return { gain: card.getAttribute("data-gain"), enabled: !button.disabled, reason: button.getAttribute("aria-describedby"), text: card.textContent! };
  };
  it("never highlights or enables extra games that cost projected points under the points goal", () => {
    const card = show({ netAGP: 2, netPoints: -7 }, { goal: "points" });
    expect(card).toMatchObject({ gain: "false", enabled: false });
    expect(card.text).toContain("No gain: 7 fewer projected points than holding (+2 active games)");
    expect(document.getElementById(card.reason!)!.textContent).toMatch(/^No gain: 7 fewer/);
    // The list's sort never changes the goal.
    expect(show({ netAGP: 2, netPoints: -7 }, { goal: "points", emphasis: "games" })).toMatchObject({ gain: "false", enabled: false });
  });
  it("judges the same swap by games under the starts goal", () => {
    expect(show({ netAGP: 2, netPoints: -7 }, { goal: "games", emphasis: "games" })).toMatchObject({ gain: "true", enabled: true });
    const fewer = show({ netAGP: -1, netPoints: 5 }, { goal: "games" });
    expect(fewer).toMatchObject({ gain: "false", enabled: false });
    expect(fewer.text).toContain("No gain: 1 fewer active game than holding (+5 projected points)");
  });
  it("breaks a tie on the other measure and gives a full tie to holding", () => {
    expect(show({ netAGP: 1, netPoints: 0 }, { goal: "points" })).toMatchObject({ gain: "true", enabled: true });
    expect(show({ netAGP: -1, netPoints: 0 }, { goal: "points" }).text).toContain("No gain: same projected points as holding, 1 fewer active game");
    const tie = show({ netAGP: 0, netPoints: 0 }, { goal: "points" });
    expect(tie).toMatchObject({ gain: "false", enabled: false });
    expect(tie.text).toContain("No gain this week");
  });
  it("never calls unknown points a gain or a loss", () => {
    const open = { netAGP: 2, netPoints: null, dropped: [], steps: [{ ...plan.steps[0], dropPlayerId: undefined }] };
    cleanup();
    render(<CandidateCard {...props} goal="points" plan={{ ...plan, ...open }} />);
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("false");
    expect(screen.queryByText(/^No gain/)).toBeNull();
    // The add drops nobody and its extra games are known, so the manager may still choose it.
    expect((screen.getByRole("button", { name: "Use this swap: add Available Wing" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("holds a verified category swap that loses starts or improves no category", () => {
    const row = (delta: number, direction: "higher" | "lower" = "higher") => ({ key: "GAA", direction, ratio: true, multiplier: 1, before: 1, after: 1 + delta, delta, gain: null, sacrifice: null, components: null, opponent: 1, coverage: "known" as const, reason: null });
    const category = (over: Partial<CandidatePlan>) => show({ netPoints: null, categoryComparisonVerified: true, ...over }, { categories: true }).enabled;
    expect(category({ netAGP: -1 })).toBe(false);
    expect(category({ netAGP: 0, categoryBreakdown: [row(0), row(0.2, "lower")] })).toBe(false);
    expect(category({ netAGP: 0, categoryBreakdown: [row(0), row(-0.2, "lower")] })).toBe(true);
    expect(category({ netAGP: 1, categoryBreakdown: [row(0.2, "lower")] })).toBe(true);
  });
});

describe("a swap ranked for the manager's category (TJ #344)", () => {
  const change = (key: string, delta: number | null, direction: "higher" | "lower" = "higher") => ({ key, direction, ratio: key.includes("AVERAGE"), multiplier: 1, before: delta === null ? null : 9, after: delta === null ? null : 9 + delta, delta,
    gain: null, sacrifice: null, components: null, opponent: null, coverage: delta === null ? "incomplete" as const : "known" as const, reason: null });
  const render_ = (over: Partial<CandidatePlan>, focus: { key: string; direction: "higher" | "lower" } | null = { key: "SHOTS_ON_GOAL", direction: "higher" }, extra = {}) => {
    cleanup();
    render(<CandidateCard {...props} categories focus={focus} canSelectPlan selectPlan={vi.fn()} plan={{ ...plan, netPoints: null, categoryComparisonVerified: false, ...over }} {...extra} />);
    return screen.getByRole("button", { name: /^Use this swap/ }) as HTMLButtonElement;
  };
  const shots = [change("SHOTS_ON_GOAL", 14), change("HITS", -2)];
  it("allows a known improvement with a lost start and no opponent, and says what it is for and what it costs", () => {
    const button = render_({ netAGP: -1, categoryBreakdown: shots });
    expect([button.disabled, button.textContent]).toEqual([false, "Use this swap for SOG"]);
    expect(screen.getByText("+14 for SOG. Costs you 1 start")).toBeTruthy();
    expect(screen.getByText(/^HIT -2/)).toBeTruthy();
  });
  it("marks the start count partial when a rostered player's team isn't confirmed", () => {
    render_({ netAGP: -1, categoryBreakdown: shots, uncountedPlayerIds: ["drop"] });
    expect(screen.getByText("+14 for SOG. Costs you 1 start (partial)")).toBeTruthy();
  });
  const saves = [change("SAVES_GOALIE", 30)], SAVES = { key: "SAVES_GOALIE", direction: "higher" as const };
  const starts = (over: object) => ({ value: 0.6, skaterGames: 0, goalieStarts: 0.6, confirmedStarts: 0, unknownPlayerIds: [] as string[], ...over });
  it("counts goalie starts by chance in what a category swap costs or adds (TJ #342)", () => {
    render_({ netAGP: 0.6, starts: starts({}), categoryBreakdown: saves }, SAVES);
    expect(screen.getByText("+30 for SV. Starts: +0.6 projected goalie starts")).toBeTruthy();
    render_({ netAGP: -0.4, starts: starts({ value: -0.4, skaterGames: -1 }), categoryBreakdown: saves }, SAVES);
    expect(screen.getByText("+30 for SV. Starts: -1 active game, +0.6 projected goalie starts")).toBeTruthy();
  });
  it("calls a goalie-category gain uncertain while a start chance is unknown: not a gain, still the manager's to choose (TJ #434)", () => {
    const uncertain = { netAGP: 0.6, starts: starts({ unknownPlayerIds: ["g"], range: [-0.4, 0.6] }) };
    const button = render_({ ...uncertain, categoryBreakdown: saves }, SAVES);
    expect(button.disabled).toBe(false);
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("false");
    expect(screen.getByText(/^Uncertain: \+30 for SV, but a goalie's start chance isn't known, so holding could be better/)).toBeTruthy();
    // A projected loss is uncertain too, but nothing the manager would choose for this category.
    expect(render_({ ...uncertain, categoryBreakdown: [change("SAVES_GOALIE", -27)] }, SAVES).disabled).toBe(true);
    expect(screen.getByText(/^Uncertain: -27 for SV, but a goalie's start chance isn't known\./)).toBeTruthy();
    // A skater category doesn't turn on the goalie, but the starts it costs still do.
    render_({ ...uncertain, categoryBreakdown: shots });
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("true");
    expect(screen.getByText("+14 for SOG. Starts: +0.6 projected goalie starts, a goalie start chance not known")).toBeTruthy();
  });
  it("keeps today's rule when no category is chosen", () => {
    const button = render_({ netAGP: -1, categoryBreakdown: shots }, null);
    expect([button.disabled, button.textContent]).toEqual([true, "Use this swap"]);
  });
  it("blocks a worse, equal or unknown change, an unknown allowance, and an Out player", () => {
    for (const delta of [-3, 0, null]) expect(render_({ netAGP: 2, categoryBreakdown: [change("SHOTS_ON_GOAL", delta)] }).disabled).toBe(true);
    expect(render_({ netAGP: 1, categoryBreakdown: shots, budgetVerified: false }).disabled).toBe(true);
    expect(render_({ netAGP: 1, categoryBreakdown: shots }, undefined, { player: { ...player, injury: { status: "O", label: "Out", note: null } } }).disabled).toBe(true);
  });
  it("counts a drop as better where lower is better", () => {
    const focus = { key: "GOALS_AGAINST_AVERAGE", direction: "lower" as const };
    expect(render_({ netAGP: 0, categoryBreakdown: [change("GOALS_AGAINST_AVERAGE", -0.4, "lower")] }, focus).disabled).toBe(false);
    expect(render_({ netAGP: 0, categoryBreakdown: [change("GOALS_AGAINST_AVERAGE", 0.4, "lower")] }, focus).disabled).toBe(true);
  });
});

/** RSO slice 7 and the Most starts tie rule (TJ, 2026-12-21). */
describe("what a swap card says", () => {
  const snapshot = (acquisitionTiming: string) => ({ context: { timeZone: "America/New_York" }, rules: { acquisitionTiming, scoring: { mode: "points" } }, players: [], games: [], evidence: {} }) as any;
  const at = (effectiveAt: string) => ({ ...plan, steps: [{ ...plan.steps[0], effectiveAt }] });
  it("lists the same starts with more points without calling it a gain", () => {
    render(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 0, netPoints: 5 }} />);
    expect(screen.getByText("Same starts, +5 pts")).toBeTruthy();
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("false");
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(false);
  });
  it("says Uncertain, not a gain, while an unknown goalie chance could make holding better (TJ #434)", () => {
    const starts = { value: 0.15, skaterGames: 0, goalieStarts: 0.15, confirmedStarts: 0, unknownPlayerIds: ["own"], range: [-2.85, 0.15] as [number, number] };
    const view = render(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 0.15, netPoints: -14.4, starts }} />);
    expect(screen.getByText("Uncertain: +0.15 projected goalie starts from known start chances, but a goalie's start chance isn't known, so holding could be better")).toBeTruthy();
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("false");
    view.rerender(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 1.2, netPoints: 2, starts: { ...starts, value: 1.2, goalieStarts: 1.2, range: [1.2, 2.2] } }} />);
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("true"); expect(screen.queryByText(/^Uncertain/)).toBeNull();
  });
  it("calls level points with a missing projection neither a gain nor a loss, whatever the starts (TJ #336)", () => {
    const view = render(<CandidateCard {...props} goal="points" plan={{ ...plan, netAGP: 2, netPoints: 0, pointsIncomplete: true }} />);
    expect(screen.getByText("+2 active games; level on known points, but some projections are missing")).toBeTruthy();
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("false");
    view.rerender(<CandidateCard {...props} goal="points" plan={{ ...plan, netAGP: 2, netPoints: 0 }} />);
    expect(screen.getByRole("article").getAttribute("data-gain")).toBe("true");
  });
  it("says when the add takes effect in league time, only when the league's timing is known", () => {
    const free = { ...player, availability: "free_agent" as const };
    const view = render(<CandidateCard {...props} player={free} plan={at("2026-10-26T22:59:00Z")} snapshot={snapshot("same_day")} />);
    expect(screen.getByText("Effective Mon 6:59 PM")).toBeTruthy();
    view.rerender(<CandidateCard {...props} plan={at("2026-10-27T07:00:00Z")} snapshot={snapshot("same_day")} />);
    expect(screen.getByText("Effective Tue 3:00 AM if the claim goes through")).toBeTruthy();
    view.rerender(<CandidateCard {...props} player={free} plan={at("2026-10-26T22:59:00Z")} snapshot={snapshot("unknown")} />);
    expect(screen.queryByText(/^Effective/)).toBeNull();
    expect(screen.getByText("When this add takes effect isn't confirmed")).toBeTruthy();
  });
  it("says whether the suggested week plan uses the player", () => {
    const step = (playerId: string) => ({ ...plan.steps[0], playerId });
    const view = render(<CandidateCard {...props} snapshot={snapshot("same_day")} weekPlan={[step("other")]} />);
    expect(screen.getByText(/ · not in the suggested week plan$/)).toBeTruthy();
    view.rerender(<CandidateCard {...props} snapshot={snapshot("same_day")} weekPlan={[step("other"), step("add")]} />);
    expect(screen.getByText(/ · in the suggested week plan$/)).toBeTruthy();
    view.rerender(<CandidateCard {...props} snapshot={snapshot("same_day")} weekPlan={[]} />);
    expect(screen.queryByText(/week plan/)).toBeNull();
  });

  // TJ #331: unknown points are not "no gain", and unknown active games are not a projection problem.
  it.each([
    ["points", 0, null, "Same active games as holding; points unknown"],
    ["points", -1, null, "1 fewer active game than holding; points unknown"],
    ["points", 2, null, "+2 active games; points unknown"],
    ["games", 0, null, "Same active games as holding; points unknown"],
    ["games", 2, null, "+2 active games; points unknown"],
    ["points", null, null, "Active games and points can't be compared yet"],
    ["points", null, 3, "+3 projected points; active games unknown"],
    ["points", 0, 0, "No gain this week"],
  ] as const)("says what is unknown instead of 'no gain' (%s goal, AGP %s, points %s)", (goal, netAGP, netPoints, text) => {
    render(<CandidateCard {...props} goal={goal} emphasis={goal} plan={{ ...plan, netAGP, netPoints }} />);
    expect(screen.getByText(text)).toBeTruthy();
  });
  it("names the missing input behind an unknown Net AGP, not projections", () => {
    const { container } = render(<CandidateCard {...props} plan={{ ...plan, netAGP: null, netPoints: null }} />);
    const title = (metric: string) => container.querySelector(`[data-metric='${metric}'] strong`)?.getAttribute("title");
    expect(title("games")).toBe("Your roster, schedule or league rules are incomplete, so active games can't be compared");
    expect(title("points")).toBe("Not enough projection data yet");
  });
  it("marks points partial and names the player whose unprojected games the swap changes (TJ #334)", () => {
    const { container } = render(<CandidateCard {...props} nameOf={id => id === "u" ? "No Projection" : id} plan={{ ...plan, partialPlayerIds: ["u"] }} />);
    const metric = container.querySelector("[data-metric='points']")!;
    expect(metric.textContent).toContain("partial");
    expect(metric.querySelector("strong")!.getAttribute("title")).toBe("Projected points only. This swap also changes games for No Projection, who has no projection");
  });
  it("shows projected goalie starts apart from whole active games, never as one number (TJ #342)", () => {
    const starts = { value: 0.95, skaterGames: 0, goalieStarts: 0.95, confirmedStarts: 0, unknownPlayerIds: [] };
    const { container, rerender } = render(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 0.95, netPoints: 4, starts }} />);
    const metric = (name: string) => container.querySelector(`[data-metric='${name}']`);
    expect(metric("goalie-starts")!.textContent).toBe("+0.95Net proj. G starts");
    expect(metric("games")).toBeNull();
    expect(container.textContent).toContain("+0.95 projected goalie starts, +4 projected points");
    expect(container.textContent).not.toMatch(/0\.9\d* (active game|AGP)/);
    rerender(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 1.7, netPoints: 4, starts: { value: 1.7, skaterGames: 2, goalieStarts: -0.3, confirmedStarts: 0, unknownPlayerIds: ["g"] } }} nameOf={id => id === "g" ? "Goalie G" : id} />);
    expect([metric("games")!.textContent, metric("goalie-starts")!.textContent]).toEqual(["+2Net AGP", "−0.3Net proj. G starts partial"]);
    expect(metric("goalie-starts")!.querySelector("strong")!.getAttribute("title")).toBe("Start chance not known for Goalie G");
  });
  it("does not call a swap with an unknown start chance no gain", () => {
    render(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 0, netPoints: 0, starts: { value: 0, skaterGames: 0, goalieStarts: 0, confirmedStarts: 0, unknownPlayerIds: ["g"] } }} />);
    expect(screen.getByText("No known gain: a goalie's start chance isn't known")).toBeTruthy();
  });
  it("names a scored stat the points leave out", () => {
    const { container } = render(<CandidateCard {...props} pointsPartial pointsWithout="without goalie losses; may be too high" />);
    expect(container.querySelector("[data-metric='points'] strong")!.getAttribute("title")).toBe("Projected points without goalie losses; may be too high");
  });
  it("marks a Net AGP that leaves out a rostered player as partial and names the player", () => {
    const { container } = render(<CandidateCard {...props} nameOf={id => id === "t" ? "No Team" : id} plan={{ ...plan, netAGP: 2, netPoints: null, uncountedPlayerIds: ["t"] }} />);
    const metric = container.querySelector("[data-metric='games']")!;
    expect(metric.textContent).toContain("+2");
    expect(metric.textContent).toContain("partial");
    expect(metric.querySelector("strong")!.getAttribute("title")).toBe("Leaves out No Team: NHL team not confirmed");
  });
  it("lets a swap that adds starts be used under Most starts while its points are unknown, but not under points", () => {
    const { rerender } = render(<CandidateCard {...props} goal="games" plan={{ ...plan, netAGP: 2, netPoints: null }} />);
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(false);
    rerender(<CandidateCard {...props} goal="points" plan={{ ...plan, netAGP: 2, netPoints: null }} />);
    expect((screen.getByRole("button", swap) as HTMLButtonElement).disabled).toBe(true);
  });
});

it("a free agent ruled out of a game carries the date, the reason and the advice to check (P5-12)", () => {
  const workspace = defaultWorkspace(new Date("2026-10-13T12:00:00Z"));
  const game = (id: string, date: string) => ({ id, date, startsAt: `${date}T23:00:00Z`, teamAbbreviation: "CAR", opponent: "OTT", home: true, status: "scheduled" as const });
  const line = (gameId: string, appearanceProbability: number | null) => ({ playerId: "add", gameId, appearanceProbability, issuedAt: "2026-10-13T12:00:00Z", limitations: [], stats: {} });
  const snapshot = (chance: number | null) => ({ ...workspace, context: { ...workspace.context, startDate: "2026-10-13", endDate: "2026-10-16" }, id: "range", players: [player], games: [game("1", "2026-10-14"), game("2", "2026-10-16")],
    forecasts: [line("1", chance), line("2", null)], lockedAssignments: [], evidence: {}, opponent: null, realized: {} }) as never;
  const view = render(<CandidateCard {...props} snapshot={snapshot(0)} />);
  expect(screen.getByText("Ruled out Oct 14").getAttribute("title")).toMatch(/^Ruled out for this game, so he isn't counted\. Source: .* Check his status before adding\.$/);
  view.rerender(<CandidateCard {...props} snapshot={snapshot(null)} />);
  expect(screen.queryByText(/Ruled out/)).toBeNull();
});
