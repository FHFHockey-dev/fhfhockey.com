import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import StreamingItinerary from "./StreamingItinerary";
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
    expect(screen.getByText(/^No streaming plan: nobody on your roster can be dropped \(out, in a reserve slot, 50%\+ owned/)).toBeTruthy();
    expect(screen.queryByText(/Protected/)).toBeNull();
  });

  it("turns the rules-review prompt into a button that opens Acquisitions", () => {
    const onReviewRules = vi.fn();
    render(<StreamingItinerary {...props} onReviewRules={onReviewRules} />);

    expect(screen.getByText(/^To plan pickups, set when adds take effect and adds used per pickup\./)).toBeTruthy();
    expect(screen.queryByText(/acquisition/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Review Acquisitions" }));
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
  it("leaves unknown points usable, and keeps a chosen goalie minimum as the stated exception", () => {
    expect(shown(chain(2, null, "outcome")).disabled).toBe(false);
    const minimum = { goalieMinimum: { required: 3, baseline: 2, met: false, cover: true } };
    expect(shown(chain(0, -2, "outcome", { evaluation: { objective: "outcome", goalie: { risk: false, projected: 3 } } }), minimum).disabled).toBe(false);
    expect(screen.getByText("It covers your goalie minimum, but projects 2 fewer points than holding your roster.")).toBeTruthy();
    expect(shown(chain(0, -2, "outcome", { evaluation: { objective: "outcome", goalie: { risk: true, projected: 2 } } }), minimum).disabled).toBe(true);
  });
});
