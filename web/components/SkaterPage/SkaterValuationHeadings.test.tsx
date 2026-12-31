import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import SkaterLeaderboard from "./SkaterLeaderboard";
import type { SkaterGameRow, SkaterWeek, YahooSkaterRow } from "./skaterTypes";

const scrollToDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

beforeEach(() => {
  // JSDOM does not implement the browser viewport observer used by SkaterTable.
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: () => {} });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (scrollToDescriptor) Object.defineProperty(HTMLElement.prototype, "scrollTo", scrollToDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

const gameRows: SkaterGameRow[] = [
  { player_id: 1, player_name: "Invented One", date: "2026-10-10",
    goals: 1, assists: 1, points: 2, shots: 4, toi_per_game: 1200 },
  { player_id: 2, player_name: "Invented Two", date: "2026-10-10",
    goals: 0, assists: 1, points: 1, shots: 2, toi_per_game: 600 }
];
const yahooRows: YahooSkaterRow[] = [
  { player_id: "1", percent_ownership: 37.5, average_draft_pick: 25, percent_drafted: 0.9 },
  { player_id: "2", percent_ownership: null, average_draft_pick: null, percent_drafted: null }
];
const matchupWeeks: SkaterWeek[] = [
  { key: "invented:1", startDate: "2026-10-05", endDate: "2026-10-11", weekNumber: 1 }
];

function assertValuation(label: "OWN%" | "ADP", renderedValue: string) {
  const table = within(screen.getByRole("table"));
  const heading = table.getByRole("columnheader", { name: label });
  expect(heading).toBeInTheDocument();
  expect(table.queryByRole("columnheader", { name: "OWN%/ADP" })).not.toBeInTheDocument();
  expect(table.queryByRole("columnheader", { name: label === "OWN%" ? "ADP" : "OWN%" })).not.toBeInTheDocument();
  const knownRow = table.getByRole("row", { name: /Invented One/ });
  const unknownRow = table.getByRole("row", { name: /Invented Two/ });
  const columnIndex = table.getAllByRole("columnheader").indexOf(heading);
  expect(within(knownRow).getAllByRole("cell")[columnIndex]).toHaveTextContent(renderedValue);
  expect(within(unknownRow).getAllByRole("cell")[columnIndex]).toHaveTextContent("N/A");
}

describe("Skater Variance valuation headings", () => {
  const cases = ["Value Overview", "Metrics", "Advanced Analytics"].flatMap((tab) => [
    { tab, label: "OWN%" as const, value: "37.5%" },
    { tab, label: "ADP" as const, value: "25.0" }
  ]);
  it.each(cases)(
    "shows $label in the $tab tab and preserves its values",
    ({ tab, label, value }) => {
      render(<SkaterLeaderboard seasonId={20262027} gameRows={gameRows}
        yahooRows={yahooRows} matchupWeeks={matchupWeeks} />);
      fireEvent.click(screen.getByRole("tab", { name: tab }));
      if (label === "ADP") fireEvent.click(screen.getByRole("button", { name: "Relative to ADP" }));
      assertValuation(label, value);
      if (label === "ADP") {
        fireEvent.click(screen.getByRole("button", { name: "Relative to Ownership" }));
        assertValuation("OWN%", "37.5%");
      }
    }
  );
  it.each([
    { title: "% OK weeks", shortened: "% OK" },
    { title: "% Good weeks", shortened: "% Good" }
  ])("uses the original Value Overview column title $title", ({ title, shortened }) => {
    render(<SkaterLeaderboard seasonId={20262027} gameRows={gameRows}
      yahooRows={yahooRows} matchupWeeks={matchupWeeks} />);
    const table = within(screen.getByRole("table"));
    expect(table.getByRole("columnheader", { name: title })).toBeInTheDocument();
    expect(table.queryByRole("columnheader", { name: shortened })).not.toBeInTheDocument();
  });

});
