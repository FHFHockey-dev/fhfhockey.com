import React, { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { fixtureRecords } from "lib/skoElement/fixtures";
import retainedPacket from "lib/sko/retainedGoalieGames.json";
import RetainedVuDuPreview from "./RetainedVuDuPreview";
import SkoElementPreview, { DEFAULT_SKO_STATE, orderRows, parseSkoState, type SkoViewState } from "./SkoElementPreview";

afterEach(cleanup);

function Harness({ initial = DEFAULT_SKO_STATE, onChange }: { initial?: SkoViewState; onChange?: (state: SkoViewState) => void }) {
  const [state, setState] = useState(initial);
  return <SkoElementPreview state={state} onStateChange={next => { onChange?.(next); setState(next); }} />;
}

const rowFor = (name: string) => screen.getByRole("rowheader", { name: new RegExp(name) }).closest("tr")!;

describe("SkoElementPreview", () => {
  it("renders the signed stopping arithmetic for a disposable, exactly matched expectation", () => {
    const game = retainedPacket.games[0];
    const goalie = game.goalies[0];
    const shotExpectation = {
      gameId: game.gameId, goalieId: goalie.playerId, modelVersion: "disposable-control", population: "guarded_on_target",
      shots: game.events!.filter(s => s.goalieInNetId === goalie.playerId)
        .map(s => ({ eventId: s.eventId, saveProbability: s.eventId === 58 ? 0.75 : 0.95 })),
    };
    render(<RetainedVuDuPreview games={[{ ...game, goalies: [{ ...goalie, shotExpectation }] }]} />);
    expect(screen.getByText("100 × (16.90 − 16) / 18 = 5.00")).toBeTruthy();
    expect(screen.getByText(/Expected saves from disposable-control/)).toBeTruthy();
  });

  it("shows the fixture disclaimer and the 10-game default horizon with 5/20 options", () => {
    render(<Harness />);
    expect(screen.getByRole("note").textContent).toMatch(/FIXTURE DATA/);
    const horizon = screen.getByLabelText(/Future horizon/) as HTMLSelectElement;
    expect(horizon.value).toBe("10");
    expect([...horizon.options].map(option => option.value)).toEqual(["5", "10", "20"]);
  });

  it("shows the signed gap with its units only, no Rebound/Cooling words (decision 130), and unavailable states with reasons", () => {
    const { container } = render(<Harness />);
    expect(container.textContent).not.toMatch(/rebound|cooling|watch/i);
    const five = rowFor("Fixture Forward Five");
    expect(within(five).getByText(/^-0\.\d\d$/)).toBeTruthy();
    expect(within(five).getByText("Points per team game")).toBeTruthy();
    expect(within(rowFor("Fixture Forward Eight")).getAllByText(/Unavailable \(unknown team game status\)/).length).toBeGreaterThan(0);
    expect(within(rowFor("Fixture Forward One")).getByText("Opportunity rising; durability uncertain", { exact: false })).toBeTruthy();
  });

  it("switches to the supplied 20-game bundle and withholds a short-season gap", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.change(screen.getByLabelText(/Future horizon/), { target: { value: "20" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ horizon: 20 }));
    expect(within(rowFor("Fixture Forward Three")).getAllByText(/expected incomplete horizon/).length).toBeGreaterThan(0);
  });

  it("shows retained VuDu games separately from the fixture forward outlook", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Defense" }));
    expect(screen.getByRole("table", { name: /Defense sustainability scan/ })).toBeTruthy();
    expect(screen.queryByText("Fixture Forward One")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "VuDu goalies" }));
    const retained = within(screen.getByRole("table", { name: "Retained goalie observations" }));
    const starter = retained.getByRole("row", { name: /Daccord/ }).textContent;
    expect(starter).toContain("56:47 (3407 s)");
    expect(starter).toContain("686.23 ft ÷ 18 = 38.12 ft");
    expect(starter).toContain("16/18 saves · 88.89%");
    expect(starter).toContain("Unavailable. Missing per-event save probabilities");
    expect(retained.getByRole("row", { name: /Grubauer/ }).textContent).toContain("No appearance");
    expect(retained.getByRole("row", { name: /Meriläinen/ }).textContent).toContain("Unavailable. Missing retained play-by-play.");
    expect(screen.getByRole("heading", { name: "Fixture goalie windows and forward outlook" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "VuDu goalie context" });
    expect(within(table).getByText(/fixture outlook has no matched shot probabilities/)).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Personal prior block" })).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: "Observed job share" })).toBeTruthy();
    expect(within(table).getByText(/start relief evidence unavailable/)).toBeTruthy();
  });

  it("opens details with explanations, sources and limitations, and keeps a filtered-out selection visible", () => {
    render(<Harness />);
    const button = within(rowFor("Fixture Forward One")).getByRole("button", { name: /Details/ });
    fireEvent.click(button);
    const detail = screen.getByRole("region", { name: "Details for Fixture Forward One" });
    expect(within(detail).getByRole("heading", { name: "Current production versus this player’s prior block" })).toBeTruthy();
    expect(within(detail).getByText(/These games precede the current window/)).toBeTruthy();
    expect(within(detail).getByText(/FORGE expects less than the recent rate while its outlook is higher/)).toBeTruthy();
    // Decision 131: gap, earlier-block comparison and same-window support stay separate components.
    const comparisons = within(detail).getByRole("list", { name: "Separate comparisons for Points" });
    expect(within(comparisons).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Forecast minus recent: -0\.\d\d points per team game/),
      expect.stringMatching(/^Recent minus earlier block: \+0\.\d\d points per team game/),
      "Recent versus same-window support: Unavailable (same window support expectation not supplied)",
    ]);
    expect(within(detail).getByText(/Forecast admission: admitted/)).toBeTruthy();
    expect(within(detail).getByText(/comparison coverage, not how long a change has lasted/)).toBeTruthy();
    expect(within(detail).getByText(/PP unit role: PP1 \(fixture lineup report/)).toBeTruthy();
    expect(within(detail).getByText(/Role changes in the recent block: PP1 \(fixture lineup report\) \(effective 2026-10-05\)/)).toBeTruthy();
    expect(within(detail).getByText(/not supplied by FORGE game expectations v1/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Five" } });
    expect(screen.getByRole("region", { name: "Details for Fixture Forward One" })).toBeTruthy();
    expect(screen.getByText("This selected player is hidden by the current filters.")).toBeTruthy();
  });

  it("makes no network requests", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<Harness />);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("URL state and ordering", () => {
  it("parses shareable state and reports invalid values instead of guessing", () => {
    expect(parseSkoState({ view: "D", horizon: "5", recent: "20", target: "HITS", player: "fx-d1" }))
      .toEqual({ state: { view: "D", horizon: 5, recent: 20, target: "HITS", q: "", player: "fx-d1" }, invalid: [] });
    expect(parseSkoState({ horizon: "7", view: "X" })).toEqual({ state: DEFAULT_SKO_STATE, invalid: ["view", "horizon"] });
  });

  it("orders by signed gap with unavailable gaps last", () => {
    const ordered = orderRows(fixtureRecords(10).filter(record => record.identity.modelClass !== "G"), "POINTS");
    const gaps = ordered.map(record => record.metrics.find(metric => metric.target === "POINTS")!.gapPerTeamGame.value);
    const firstNull = gaps.indexOf(null);
    expect(gaps.slice(firstNull).every(value => value === null)).toBe(true);
    const known = gaps.slice(0, firstNull) as number[];
    expect(known).toEqual([...known].sort((a, b) => b - a));
  });
});
