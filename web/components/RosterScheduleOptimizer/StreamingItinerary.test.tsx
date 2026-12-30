import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import StreamingItinerary, { firstDayDrops } from "./StreamingItinerary";
import { STREAMING_NO_DROP } from "lib/rosterScheduleOptimizer/streamingChain";

const plan = {
  chains: [],
  alternatives: [],
  limitations: ["Streaming chains need acquisition timing and cost. Review Acquisitions."]
} as any;

const props = {
  plan,
  dates: ["2026-11-09"],
  today: "2026-11-09",
  nameOf: (id: string) => id,
  teamOf: () => null,
  selectDisabled: null,
  onSelect: () => {}
};

describe("StreamingItinerary empty state", () => {
  afterEach(cleanup);

  it("says plainly why there is no streaming plan when nobody can be dropped (TJ 2026-12-06)", () => {
    render(<StreamingItinerary {...props} plan={{ ...plan, limitations: [STREAMING_NO_DROP] }} />);
    expect(screen.getByText(/^No streaming plan: nobody on your roster can be dropped \(out, in a reserve slot, 50%\+ owned or unknown ownership/)).toBeTruthy();
    expect(screen.queryByText(/Protected/)).toBeNull();
  });

  it("turns the rules-review prompt into a button that opens Acquisitions", () => {
    const onReviewRules = vi.fn();
    render(<StreamingItinerary {...props} onReviewRules={onReviewRules} />);

    expect(screen.getByText(/^To plan pickups, set when adds take effect and adds used per pickup\./)).toBeTruthy();
    expect(screen.queryByText(/acquisition/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review add rules" }));
    expect(onReviewRules).toHaveBeenCalledTimes(1);
  });

  it("keeps the plain sentence when no handler is given", () => {
    render(<StreamingItinerary {...props} />);
    expect(screen.getByText("To plan pickups, set when adds take effect and adds used per pickup.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Review league rules/ })).toBeNull();
  });
});

describe("StreamingItinerary drop safety (TJ 2026-11-23)", () => {
  afterEach(cleanup);
  const step = { id: "s1", type: "add", playerId: "fa", dropPlayerId: "drop", at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
  const leg = { spot: 0, step, actionDate: "2026-11-09", startDate: "2026-11-09", endDate: "2026-11-09", playerId: "fa", dropPlayerId: "drop",
    games: 1, gameDates: ["2026-11-09"], points: 3, options: [] };
  const chainPlan = { chains: [{ spots: 1, legs: [leg], steps: [step], evaluation: { goalie: { risk: false } }, netGames: 1, netPoints: 3, addsUsed: 1, addsAvailable: 2 }],
    alternatives: [], limitations: [], recommended: 1 } as any;

  it("states each drop's ownership, points and AGP left, and that chains rank on projections only", () => {
    render(<StreamingItinerary {...props} plan={chainPlan} dropFacts={id => `${id === "drop" ? "Ownership 23%" : "?"} · 6.2 pts left · 2 AGP left`} />);
    expect(screen.getByText("Drop drop: Ownership 23% · 6.2 pts left · 2 AGP left")).toBeTruthy();
    expect(screen.getByText(/Ranked for each goal on projections only/)).toBeTruthy();
    expect(screen.queryByText(/average of projected fantasy points/)).toBeNull();
  });

  it("finds the roster drop of a move that waits on another move, and never counts a pickup the plan drops later", () => {
    const { dropPlayerId: _none, ...openStep } = step;
    const chained = { ...chainPlan.chains[0], legs: [{ ...leg, playerId: "first", dropPlayerId: "", step: { ...openStep, id: "s0", playerId: "first" } },
      { ...leg, spot: 1, step: { ...step, dependsOn: ["s0"] } }, { ...leg, spot: 1, startDate: "2026-11-10", playerId: "last", dropPlayerId: "fa", step: { ...step, id: "s2", playerId: "last", dropPlayerId: "fa", dependsOn: ["s1"] } }] };
    expect(firstDayDrops(chained)).toEqual(["drop"]);
    render(<StreamingItinerary {...props} plan={{ ...chainPlan, alternatives: [chained] }} />);
    expect(screen.getByRole("button", { name: /^Alternative/ }).textContent).toContain("· drop drop ·");
  });

  it("says nobody is dropped when an add takes an open roster spot, and names it as an alternative (#308)", () => {
    const { dropPlayerId: _none, ...openStep } = step;
    const open = { ...chainPlan.chains[0], legs: [{ ...leg, step: openStep, dropPlayerId: "" }], steps: [openStep] };
    const onSelect = vi.fn(), dropFacts = vi.fn(() => "facts");
    const { container, rerender } = render(<StreamingItinerary {...props} plan={{ ...chainPlan, chains: [open] }} dropFacts={dropFacts} onSelect={onSelect} />);
    expect(container.querySelector("ol p")!.textContent).toBe("ADD fa · open roster spot, nobody dropped");
    expect(dropFacts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Use this streaming plan" }));
    expect(onSelect.mock.calls[0][0]).toHaveLength(1);
    expect("dropPlayerId" in onSelect.mock.calls[0][0][0]).toBe(false);
    rerender(<StreamingItinerary {...props} plan={{ ...chainPlan, alternatives: [{ ...open, wins: ["games"] }] }} />);
    expect(screen.getByRole("button", { name: /^Alternative · most starts · no drop · \+1 AGP/ })).toBeTruthy();
  });
});

/** RSO correctness 2 (TJ #308): a chain kept for the other goal may lose to holding on this one. */
describe("StreamingItinerary against holding", () => {
  afterEach(cleanup);
  const chain = (netGames: number, netPoints: number | null, objective: "agp" | "outcome", over = {}) => {
    const step = { id: "s1", type: "add", playerId: "fa", dropPlayerId: "drop", at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
    return { spots: 1, steps: [step], legs: [{ spot: 0, step, actionDate: "2026-11-09", startDate: "2026-11-09", endDate: "2026-11-09", playerId: "fa", dropPlayerId: "drop", games: 1, gameDates: ["2026-11-09"], points: 3, options: [] }],
      evaluation: { objective, goalie: { risk: false } }, netGames, netPoints, addsUsed: 1, addsAvailable: 2, ...over };
  };
  const shown = (row: object, extra = {}) => { cleanup(); render(<StreamingItinerary {...props} plan={{ chains: [row], alternatives: [], limitations: [], recommended: 1, ...extra } as any} />);
    return screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement; };

  it("shows a most-starts alternative that loses points, but can't be used under the points goal", () => {
    render(<StreamingItinerary {...props} plan={{ chains: [chain(1, 4, "outcome")], alternatives: [{ ...chain(3, -7, "outcome"), wins: ["games"] }], limitations: [], recommended: 1 } as any} />);
    const use = () => screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement;
    expect(use().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Alternative · most starts .* · loses to holding$/ }));
    expect(use().disabled).toBe(true);
    expect(document.getElementById(use().getAttribute("aria-describedby")!)!.textContent)
      .toBe("This plan projects 7 fewer points than holding your roster. To use it, switch the lineup goal to Most starts.");
  });
  it("judges by games under the starts goal", () => {
    expect(shown(chain(3, -7, "agp")).disabled).toBe(false);
    expect(shown(chain(-1, 6, "agp")).disabled).toBe(true);
    expect(screen.getByText("This plan plays 1 fewer active game than holding your roster. To use it, switch the lineup goal to Best projected points.")).toBeTruthy();
  });
  it("won't use a plan that drops someone for unknown points under the points goal, and keeps a chosen goalie minimum as the stated exception", () => {
    // The same rule as a Best Fit card: unknown is neither a gain nor a loss, so it can't justify a drop.
    expect(shown(chain(2, null, "outcome")).disabled).toBe(true);
    expect(screen.getByText("This plan's points aren't known, so it can't be compared with holding your roster.")).toBeTruthy();
    expect(shown(chain(2, null, "agp")).disabled).toBe(false);
    const open = chain(2, null, "outcome"), { dropPlayerId: _none, ...step } = open.steps[0];
    expect(shown({ ...open, steps: [step], legs: [{ ...open.legs[0], step, dropPlayerId: "" }] }).disabled).toBe(false);
    const minimum = { goalieMinimum: { required: 3, baseline: 2, met: false, cover: true } };
    expect(shown(chain(0, -2, "outcome", { evaluation: { objective: "outcome", goalie: { risk: false, projected: 3 } } }), minimum).disabled).toBe(false);
    expect(screen.getByText("It is projected to cover your goalie minimum, but projects 2 fewer points than holding your roster.")).toBeTruthy();
    expect(shown(chain(0, -2, "outcome", { evaluation: { objective: "outcome", goalie: { risk: true, projected: 2 } } }), minimum).disabled).toBe(true);
  });
});

/** RSO correctness 3 (TJ #308): swapped options are checked as a whole plan before totals or Use this plan. */
describe("StreamingItinerary after option swaps", () => {
  afterEach(cleanup);
  const days = ["2026-11-09", "2026-11-10"];
  const option = (playerId: string, games: number, points: number, day: number) => ({ playerId, games, gameDates: [days[day]], points, recentPointsPerGame: null, recentGames: null });
  const leg = (index: number, playerId: string, dropPlayerId: string) => ({ spot: 0, actionDate: days[index], startDate: days[index], endDate: days[index], playerId, dropPlayerId, games: 2, gameDates: [days[index]], points: 6,
    step: { id: `s${index}`, type: "add", playerId, dropPlayerId, at: `${days[index]}T12:00:00Z`, effectiveAt: `${days[index]}T12:00:00Z`, conditional: true, dependsOn: index ? ["s0"] : [] },
    options: [option(playerId, 2, 6, index), option("other", 1, 2, index)] });
  const legs = [leg(0, "first", "hold"), leg(1, "second", "first")];
  const swapPlan = { chains: [{ spots: 1, legs, steps: legs.map(row => row.step), evaluation: { objective: "agp", goalie: { risk: false } }, netGames: 4, netPoints: 12, addsUsed: 2, addsAvailable: 2 }], alternatives: [], limitations: [], recommended: 1 } as any;
  const good = { usable: true, reason: null, netGames: 3, netPoints: 7, meetsGoalieMinimum: true };
  const setup = (check?: any) => {
    const onSelect = vi.fn();
    render(<StreamingItinerary {...props} dates={days} plan={swapPlan} check={check && (async (request: any) => check(request.steps))} onSelect={onSelect} />);
    return { onSelect, use: () => screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement,
      swap: async (day: string, id = "other") => { fireEvent.click(within(screen.getByRole("list", { name: `Options for ${day}` })).getByRole("button", { name: new RegExp(`^${id}`) }));
        await waitFor(() => expect(screen.queryByText(/^Checking this mix/)).toBeNull()); },
      totals: () => screen.getByLabelText("Streaming totals").textContent };
  };

  it("blocks a plan holding the same player twice, says who, and recovers when a day is changed back", async () => {
    const check = vi.fn((steps: Array<{ playerId: string }>) => new Set(steps.map(step => step.playerId)).size < steps.length
      ? { usable: false, reason: "Player other is not verified available.", netGames: 1, netPoints: 2, meetsGoalieMinimum: true } : good);
    const { use, swap, totals, onSelect } = setup(check);
    expect(check).not.toHaveBeenCalled();
    await swap("Mon, Nov 9");
    expect(totals()).toBe("Adds 2/2 · +3 AGP · +7 proj FPts (checked after swaps)");
    expect(use().disabled).toBe(false);
    await swap("Tue, Nov 10");
    expect(use().disabled).toBe(true);
    expect(totals()).toBe("Adds 2/2 · no totals for this mix");
    expect(document.getElementById(use().getAttribute("aria-describedby")!)!.textContent)
      .toBe("other is in this plan twice. A player this plan drops can't be added back, so pick someone else for one of the days.");
    fireEvent.click(use());
    expect(onSelect).not.toHaveBeenCalled();
    await swap("Tue, Nov 10", "second");
    expect(use().disabled).toBe(false);
    fireEvent.click(use());
    expect(onSelect.mock.calls[0][0].map((step: any) => [step.playerId, step.dropPlayerId])).toEqual([["other", "hold"], ["second", "other"]]);
  });
  it("names other rule breaks and unknown adds plainly, never in engine text", async () => {
    const first = setup(() => ({ ...good, usable: false, reason: "Drop conflicts with locked assignment for hold." }));
    await first.swap("Mon, Nov 9");
    expect(screen.getByText("This mix breaks a league rule, so it can't be used. Pick a different option.")).toBeTruthy();
    expect(first.use().disabled).toBe(true);
  });
  it("can't be used while the check runs, or when it fails", async () => {
    let fail!: (error: Error) => void;
    render(<StreamingItinerary {...props} dates={days} plan={swapPlan} check={() => new Promise((_, reject) => { fail = reject; })} />);
    fireEvent.click(within(screen.getByRole("list", { name: "Options for Mon, Nov 9" })).getByRole("button", { name: /^other/ }));
    const use = () => screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement;
    expect(use().disabled).toBe(true);
    expect(screen.getByLabelText("Streaming totals").textContent).toBe("Adds 2/2 · checking totals…");
    fail(new Error("Obsolete planning generation"));
    expect(await screen.findByText("This mix can't be checked against your league rules right now, so it can't be used.")).toBeTruthy();
    expect(use().disabled).toBe(true);
  });
  it("never lets an earlier swap's answer, or one for a replaced plan, stand for the plan on screen", async () => {
    const answers: Array<{ steps: any[]; resolve: (value: unknown) => void }> = [];
    const check = ({ steps }: any) => new Promise<any>(resolve => { answers.push({ steps, resolve }); });
    const view = render(<StreamingItinerary {...props} dates={days} plan={swapPlan} check={check} />);
    const pick = (day: string) => fireEvent.click(within(screen.getByRole("list", { name: `Options for ${day}` })).getByRole("button", { name: /^other/ }));
    const use = () => screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement;
    pick("Mon, Nov 9"); pick("Tue, Nov 10");
    expect(answers.map(({ steps }) => steps.map(step => step.playerId))).toEqual([["other", "second"], ["other", "other"]]);
    // The first swap was legal; its late answer must not enable the second.
    await act(async () => answers[0].resolve(good));
    expect(use().disabled).toBe(true);
    expect(screen.getByText("Checking this mix against your league rules…")).toBeTruthy();
    await act(async () => answers[1].resolve({ ...good, usable: false }));
    expect(screen.getByText(/^other is in this plan twice/)).toBeTruthy();
    // A re-plan with the same moves asks again instead of reusing the old answer.
    view.rerender(<StreamingItinerary {...props} dates={days} plan={{ ...swapPlan }} check={check} />);
    expect(use().disabled).toBe(true);
    expect(answers).toHaveLength(3);
    expect(screen.getByText("Checking this mix against your league rules…")).toBeTruthy();
  });
  it("refuses a swapped plan it can't check", async () => {
    const { use, swap } = setup();
    expect(use().disabled).toBe(false);
    await swap("Mon, Nov 9");
    expect(use().disabled).toBe(true);
    expect(screen.getByText("This mix can't be checked against your league rules right now, so it can't be used.")).toBeTruthy();
  });
  it("applies the holding rule to the checked totals, not the estimate", async () => {
    const { use, swap } = setup(() => ({ ...good, netGames: -1, netPoints: -4 }));
    await swap("Mon, Nov 9");
    expect(use().disabled).toBe(true);
    expect(screen.getByText("This plan plays 1 fewer active game than holding your roster.")).toBeTruthy();
  });
});

/** RSO slice 5 and TJ #311: line-by-line facts come from the evaluated plan, and a short stay is never silent. */
describe("StreamingItinerary facts", () => {
  afterEach(cleanup);
  const days = ["2026-11-09", "2026-11-10", "2026-11-11"];
  const leg = (index: number, playerId: string, dropPlayerId: string, end: number) => ({ spot: 0, actionDate: days[index], startDate: days[index], endDate: days[end], playerId, dropPlayerId, games: 1, gameDates: [days[index]], points: 3, options: [],
    step: { id: `s${index}`, type: "add", playerId, dropPlayerId, at: `${days[index]}T12:00:00Z`, effectiveAt: `${days[index]}T12:00:00Z`, conditional: true, dependsOn: index ? ["s0"] : [] } });
  const legs = [leg(0, "hale", "drew", 1), leg(2, "gill", "hale", 2)];
  const day = (index: number, netGames: number, netPoints: number | null, benched: string[] = []) => ({ date: days[index], netGames, netPoints, benched });
  const drop = (over = {}) => ({ playerId: "hale", games: 2, points: 6, addedHere: true, ownership: 62, widelyRostered: true, ...over });
  const chain = (over = {}) => ({ spots: 1, legs, steps: legs.map(row => row.step), evaluation: { objective: "agp", goalie: { risk: false } }, netGames: 3, netPoints: 8, addsUsed: 2, addsAvailable: 3,
    facts: { days: [day(0, 1, 3), day(1, 0, 0, ["hale"]), day(2, 2, 5)], drops: { s0: drop({ playerId: "drew", addedHere: false, ownership: 5, widelyRostered: false }), s2: drop() } },
    keep: { s2: { steps: [legs[0].step], netGames: 2, netPoints: 7 } }, ...over });
  const show = (row: object, extra = {}) => { cleanup(); return render(<StreamingItinerary {...props} dates={days} plan={{ chains: [row], alternatives: [], limitations: [], recommended: 1 } as any} dropFacts={id => `facts for ${id}`} {...extra} />); };
  const lines = () => [...document.querySelectorAll("li small")].map(node => node.textContent);

  it("runs each move's net to the plan total, and says when an added player sits", () => {
    show(chain());
    expect(screen.getByLabelText("Streaming totals").textContent).toBe("Adds 2/3 · +3 AGP · +8 proj FPts");
    expect(lines()[0]).toBe("1/3 adds · 3 proj FPts over 1 game · plan +1 AGP, +3 FPts through Tue · recheck availability");
    expect(lines()[2]).toBe("2/3 adds · 3 proj FPts over 1 game · plan +3 AGP, +8 FPts through Wed · recheck availability");
    expect(screen.getByText("HOLD hale · sits: no open slot")).toBeTruthy();
  });
  it("leaves out a running total that can't be reconciled", () => {
    show(chain({ netPoints: null }));
    expect(lines()[0]).toBe("1/3 adds · 3 proj FPts over 1 game · plan +1 AGP through Tue · recheck availability");
    show(chain({ netGames: 5 }));
    expect(lines()[0]).toBe("1/3 adds · 3 proj FPts over 1 game · recheck availability");
  });
  it("warns on the exact step that drops a widely rostered pickup and offers the plan that keeps him", () => {
    const onSelect = vi.fn();
    show(chain(), { onSelect });
    const note = screen.getByRole("note", { name: "Before you drop hale" });
    expect(note.closest("li")!.textContent).toContain("ADD gill · DROP hale");
    expect(note.textContent).toContain("hale is rostered in 62% of Yahoo leagues.");
    expect(note.textContent).toContain("Now: this plan is +3 AGP, +8 proj FPts through Wed.");
    expect(note.textContent).toContain("Later: games after Wed, Nov 11 are not priced here.");
    expect(note.textContent).toContain("Keep this player instead: +2 AGP, +7 proj FPts.");
    expect(screen.getAllByRole("note")).toHaveLength(1);
    fireEvent.click(within(note).getByRole("button", { name: "Keep hale" }));
    expect(onSelect).toHaveBeenCalledWith([legs[0].step]);
    show(chain({ keep: undefined }));
    expect(screen.getByText("There is no legal version of this plan that keeps this player.")).toBeTruthy();
  });
  it("keeps the warning on the right step when the plan starts with an IR move", () => {
    const reserve = { id: "ir", type: "reserve", playerId: "hurt", reservePosition: "IR", at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
    show(chain({ steps: [reserve, ...legs.map(row => row.step)], before: { 0: [reserve] } }));
    expect(screen.getByText("Move hurt to IR first")).toBeTruthy();
    expect(screen.getByRole("note", { name: "Before you drop hale" }).closest("li")!.textContent).toContain("ADD gill · DROP hale");
    expect(lines()).toContain("Drop drew: facts for drew");
  });
  it("never reads unknown ownership as 0%, and keeps the roster's own drop facts", () => {
    const base = chain();
    show(chain({ facts: { ...base.facts, drops: { ...base.facts.drops, s2: drop({ ownership: null, widelyRostered: false, points: null }) } } }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(lines()).toContain("Drop hale: rostered share unknown · 2 games left · FPts left unknown");
    expect(lines()).toContain("Drop drew: facts for drew");
  });
});

describe("StreamingItinerary higher-points plan (blueprint D7)", () => {
  afterEach(cleanup);
  const chain = (id: string, netGames: number, netPoints: number | null, objective = "agp") => { const step = { id, type: "add", playerId: id, dropPlayerId: "drop", at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
    return { spots: 1, steps: [step], legs: [{ spot: 0, step, actionDate: "2026-11-09", startDate: "2026-11-09", endDate: "2026-11-09", playerId: id, dropPlayerId: "drop", games: 1, gameDates: ["2026-11-09"], points: 3, options: [] }],
      evaluation: { objective, goalie: { risk: false } }, netGames, netPoints, addsUsed: 1, addsAvailable: 2, wins: ["points"] }; };
  const show = (first: object, second: object) => { cleanup(); render(<StreamingItinerary {...props} plan={{ chains: [first], alternatives: [second], limitations: [], recommended: 1 } as any} />); };
  it("never words a gain in goalie starts as a loss (TJ #342)", () => {
    const starts = (skaterGames: number, goalieStarts: number) => ({ value: skaterGames + goalieStarts, skaterGames, goalieStarts, confirmedStarts: 0, unknownPlayerIds: [] });
    const row = (net: ReturnType<typeof starts>, netPoints: number) => ({ spots: 1, legs: [], steps: [], evaluation: { objective: "agp", goalie: { risk: false } }, netGames: net.value, starts: net, netPoints, addsUsed: 1, addsAvailable: 2 });
    show(row(starts(6, 1.55), 23.6), row(starts(5, 2.35), 25.3));
    expect(screen.getByText(/^More points: another plan gives up 1 active game and adds 0\.8 projected goalie starts for 1\.7 more projected points\./)).toBeTruthy();
  });
  it("says exactly what switching gives up and gains, and opens that plan", () => {
    show(chain("a", 7, 18), chain("b", 6, 29));
    expect(screen.getByText(/^More points: another plan gives up 1 start for 11 more projected points\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See that plan" }));
    expect(screen.getByText("This plan gives up 1 start for 11 more projected points, compared with the suggested plan.")).toBeTruthy();
    expect(screen.getByText(/^Alternative with the same first drop and more projected points, not the suggested plan\./)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("stays quiet for equal starts, fewer points, unknown points and the points goal", () => {
    for (const [first, second] of [[chain("a", 7, 18), chain("b", 7, 29)], [chain("a", 7, 18), chain("b", 6, 18)], [chain("a", 7, null), chain("b", 6, 29)], [chain("a", 7, 29, "outcome"), chain("b", 6, 30, "outcome")]]) {
      show(first, second);
      expect(screen.queryByText(/more projected points/)).toBeNull();
    }
  });
});

/** TJ #331: a net that leaves out an unprojected player's starts reads as partial and names that player, wherever it shows. */
describe("StreamingItinerary partial nets", () => {
  afterEach(cleanup);
  const step = { id: "s1", type: "add", playerId: "fa", dropPlayerId: "drop", at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
  const leg = { spot: 0, step, actionDate: "2026-11-09", startDate: "2026-11-09", endDate: "2026-11-09", playerId: "fa", dropPlayerId: "drop", games: 1, gameDates: ["2026-11-09"], points: 3, options: [] };
  const facts = (partial: string[]) => ({ days: [{ date: "2026-11-09", netGames: 2, netPoints: 4, totalGames: 2, totalPoints: 4, partial, totalPartial: partial, benched: [], gained: [], displaced: [], roster: [] }], drops: {}, partial, assignments: [] });
  const row = (partial: string[], netPoints: number | null = 4) => ({ spots: 1, legs: [leg], steps: [step], evaluation: { goalie: { risk: false } }, netGames: 2, netPoints, addsUsed: 1, addsAvailable: 2, facts: facts(partial) });
  const show = (rows: object[], extra = {}) => { cleanup(); render(<StreamingItinerary {...props} plan={{ chains: [rows[0]], alternatives: rows.slice(1), limitations: [], recommended: 1 } as any} {...extra} />); };
  const lineup = (games: number, points: number | null) => ({ games, points, goalieStarts: 0, unknownStarts: [], unpriced: [] });
  const summary = () => screen.getByRole("group", { name: "Plan against Hold" });
  it("keeps the Plan choice, counts, totals and missing starts together", () => {
    const one = row([]), two = { ...row(["storm"], 16), spots: 2, addsUsed: 3, addsAvailable: 4, netGames: 8,
      facts: { ...facts(["storm"]), hold: lineup(60, 285), plan: { ...lineup(68, 301), unpriced: ["storm"] } } };
    render(<StreamingItinerary {...props} plan={{ ...plan, chains: [two, one, one], recommended: 2 }} grid={() => null} />);
    const picker = screen.getByRole("combobox", { name: "Plan. 1 spot (2) · 2 spots (1)" }) as HTMLSelectElement;
    expect(picker.selectedOptions[0].text).toBe("2 spots · +8 AGP · suggested");
    expect(picker.options[1].text).toBe("1 spot · +2 AGP");
    expect(screen.getByRole("button", { name: "Use this streaming plan" }).textContent).toBe("Use plan");
    expect(summary().textContent).toBe("AGP 60 → 68 (+8) · Pts 285 → 301 (+16) · Adds 3/4 · partial ⓘ");
    fireEvent.focus(within(summary()).getByRole("button"));
    expect(screen.getByRole("tooltip").textContent).toContain("Partial: leaves out starts with no projected points: storm.");
  });
  it("prints whole points after rounding and names missing goalie chances without inventing a change", () => {
    show([{ ...row([], 15.999999999999943), netGames: 8, addsUsed: 3, addsAvailable: 4, facts: { ...facts([]),
      hold: { ...lineup(60, 285.00000000000006), unknownStarts: ["pax"] }, plan: { ...lineup(68, 301), unknownStarts: ["pax"] } } }], { grid: () => null });
    expect(summary().textContent).toBe("AGP 60 → 68 (+8) · Pts 285 → 301 (+16) · Adds 3/4 · partial ⓘ");
    fireEvent.focus(within(summary()).getByRole("button"));
    expect(screen.getByRole("tooltip").textContent).toBe("Hold: Partial: start chance not known for pax. Plan: Partial: start chance not known for pax.");
  });
  it("preserves point precision, losses and unknown values, and omits points in category leagues", () => {
    const compare = (points: number | null, pointsLeague = true) => show([{ ...row([], points === null ? null : -1.4),
      facts: { ...facts([]), hold: lineup(2, 285.4), plan: lineup(4, points) } }], { grid: () => null, pointsLeague });
    compare(284);
    expect(summary().textContent).toBe("AGP 2 → 4 (+2) · Pts 285.4 → 284 (-1.4) · Adds 1/2");
    compare(null);
    expect(summary().textContent).toBe("AGP 2 → 4 (+2) · Pts 285.4 → ? (?) · Adds 1/2");
    compare(null, false);
    expect(summary().textContent).toBe("AGP 2 → 4 (+2) · Adds 1/2");
  });
  it("marks the plan net and names who it leaves out", () => {
    show([row(["storm"])]);
    expect(screen.getByLabelText("Streaming totals").textContent).toContain("proj FPts partial");
    expect(screen.getByText("Partial: leaves out starts with no projected points: storm.")).toBeTruthy();
    expect(screen.getByText(/plan \+2 AGP, \+4 FPts partial through/)).toBeTruthy();
  });
  it("marks an alternative and names who it leaves out", () => {
    show([row([]), { ...row(["storm"]), wins: ["points"] }]);
    expect(screen.getByRole("button", { name: /^Alternative/ }).textContent).toContain("+4 FPts partial (no projection: storm)");
    expect(screen.queryByText(/^Partial:/)).toBeNull();
  });
  it("names a stat nothing projects, and says nothing for a complete net, an unknown one or a category league", () => {
    show([row([])], { partialText: () => "Partial: without goalie losses" }); expect(screen.getByText("Partial: without goalie losses.")).toBeTruthy();
    for (const [item, extra] of [[row([]), {}], [row(["storm"], null), {}]] as const) { show([item], extra); expect(screen.queryByText(/artial/)).toBeNull(); }
    show([row(["storm"])], { pointsLeague: false }); expect(screen.queryByText(/^Partial:/)).toBeNull();
  });
  it("never prints a goalie's start chances as active games, on the plan, the running net or an alternative (TJ #342)", () => {
    const starts = { value: 2.95, skaterGames: 2, goalieStarts: .95, unknownPlayerIds: ["pax"] }, base = row([]);
    const mixed = { ...base, netGames: 2.95, starts, facts: { ...base.facts, days: [{ ...base.facts.days[0], netGames: 2, totalGames: 2, starts, totalStarts: starts }] } };
    show([mixed, { ...mixed, wins: ["games"] }]);
    expect(screen.getByLabelText("Streaming totals").textContent).toContain("+2 AGP, +0.95 proj. G starts · +4 proj FPts partial");
    expect(screen.getByText("Partial: start chance not known for pax.")).toBeTruthy(); expect(screen.getByText(/plan \+2 AGP, \+0\.95 proj\. G starts, \+4 FPts partial through/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Alternative/ }).textContent).toContain("+2 AGP, +0.95 proj. G starts partial (start chance not known: pax)"); expect(document.body.textContent).not.toMatch(/2\.95|3\.0 AGP|2\.9 AGP/);
  });
});

/** TJ #334: credited, confirmed and projected goalie games stay apart, and a projection never says the minimum is met. */
describe("StreamingItinerary goalie minimum", () => {
  afterEach(cleanup);
  const line = (minimum: object, goalie: object, extra = {}) => { cleanup(); const row = { spots: 1, legs: [], steps: [], evaluation: { goalie: { risk: false, projected: 3.4, ...goalie } }, netGames: 1, netPoints: 1, addsUsed: 1, addsAvailable: 2 };
    render(<StreamingItinerary {...props} plan={{ chains: [row], alternatives: [], limitations: [], recommended: 1, goalieMinimum: { required: 3, baseline: 2.1, met: true, cover: true, counts: "appearances", countsInferred: true, credited: 1, confirmed: 1, creditedMeets: false, ...minimum } } as any} {...extra} />); return screen.getByLabelText("Goalie minimum").textContent; };
  it("names what the league counts, labels an inferred rule, and keeps the three numbers apart", () => {
    expect(line({}, { credited: 1, confirmed: 1 })).toBe("Goalie minimum: 3 appearances (RSO's reading of your league; check League rules) · 1 credited, 1 confirmed · projected 2.1 with no moves, 3.4 with this plan · projected to meet it");
    expect(line({}, { credited: 1 }, { goalieRuleConfirmed: true })).toContain("Goalie minimum: 3 appearances · 1 credited");
    expect(line({ counts: "starts", countsInferred: false, credited: null, confirmed: 0 }, { credited: null, risk: true })).toBe("Goalie minimum: 3 starts · credited not known · projected 2.1 with no moves, 3.4 with this plan · projected to miss it");
  });
  it("says met only from credited games", () => {
    expect(line({}, { credited: 3, minimumSatisfied: true })).toMatch(/· met$/); expect(line({ creditedMeets: true }, {})).toMatch(/· met$/); expect(line({}, { credited: 2 })).not.toMatch(/· met$/);
  });
});

/** The search can replace the plans while one is on screen; what the manager picked, and what "Use" selects, must not change. */
describe("StreamingItinerary keeps the plan the manager is looking at", () => {
  afterEach(cleanup);
  const plan = (playerId: string, dropPlayerId: string) => { const step = { id: `add-${playerId}`, type: "add", playerId, dropPlayerId, at: "2026-11-09T12:00:00Z", effectiveAt: "2026-11-09T12:00:00Z", conditional: false, dependsOn: [] };
    return { spots: 1, legs: [{ spot: 0, step, actionDate: "2026-11-09", startDate: "2026-11-09", endDate: "2026-11-09", playerId, dropPlayerId, games: 1, gameDates: ["2026-11-09"], points: 3, options: [] }], steps: [step], evaluation: { goalie: { risk: false } }, netGames: 2, netPoints: 4, addsUsed: 1, addsAvailable: 2 }; };
  const [first, second, third] = [plan("one", "x"), plan("two", "y"), plan("three", "z")], onSelect = vi.fn();
  const element = (chains: object[], extra = {}) => <StreamingItinerary {...props} onSelect={onSelect} plan={{ chains, alternatives: [], limitations: [], recommended: 1 } as any} {...extra} />;
  const used = () => { onSelect.mockClear(); fireEvent.click(screen.getByRole("button", { name: "Use this streaming plan" })); return onSelect.mock.calls[0][0][0].playerId; };
  const pick = (index: number) => fireEvent.click(within(screen.getByRole("group", { name: "Stream spots" })).getAllByRole("button")[index]);
  it("keeps the picked plan when the finished search adds or reorders plans, and falls back to the suggestion only when it is gone", () => {
    const view = render(element([first, second])); pick(1); expect(used()).toBe("two");
    view.rerender(element([third, first, second])); expect(used()).toBe("two");
    view.rerender(element([], { plan: undefined })); view.rerender(element([first, second])); expect(used()).toBe("two"); // recomputing
    view.rerender(element([third, first])); expect(used()).toBe("three");
  });
  it("shows the better plan once the manager asks for it, also over a chosen or picked one", () => {
    const chosen = { chosen: second.steps }, view = render(element([first, second], chosen)); expect(used()).toBe("two");
    view.rerender(element([third, second], { ...chosen, suggestedAsked: 1 })); expect(used()).toBe("three");
    view.rerender(element([first, second, third], { chosen: third.steps, suggestedAsked: 1 })); expect(used()).toBe("three");
  });
});

describe("StreamingItinerary with an unknown goalie chance (TJ #434)", () => {
  afterEach(cleanup);
  const starts = { value: 0.15, skaterGames: 0, goalieStarts: 0.15, confirmedStarts: 0, unknownPlayerIds: ["own"], range: [-2.85, 0.15] };
  const row = (extra = {}) => ({ spots: 1, legs: [], steps: [], evaluation: { objective: "agp", goalie: { risk: false } }, netGames: 0.15, netPoints: -1, starts, addsUsed: 1, addsAvailable: 2, ...extra });
  const show = (item: object) => { cleanup(); render(<StreamingItinerary {...props} plan={{ chains: [item], alternatives: [], limitations: [], recommended: 1 } as any} />); };
  it("calls an unproven plan Uncertain and still lets the manager use it", () => {
    show(row()); expect(screen.getByText("Uncertain:").closest("p")!.textContent).toBe("Uncertain: a goalie's start chance isn't known, so holding your roster could be better.");
    expect((screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("stays quiet for a proven gain, and still blocks a proven loss", () => {
    show(row({ netGames: 1.2, starts: { ...starts, value: 1.2, goalieStarts: 1.2, range: [1.2, 2.2] } })); expect(screen.queryByText("Uncertain:")).toBeNull();
    show(row({ netGames: -2, starts: { ...starts, value: -2, goalieStarts: -2, range: [-3, -1] } })); expect((screen.getByRole("button", { name: "Use this streaming plan" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
