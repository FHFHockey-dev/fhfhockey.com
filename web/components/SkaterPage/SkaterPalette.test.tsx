import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SkaterLeaderboard from "./SkaterLeaderboard";
import type { SkaterGameRow, SkaterWeek, YahooSkaterRow } from "./skaterTypes";

const oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: () => {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals();
  if (oldScroll) Object.defineProperty(HTMLElement.prototype, "scrollTo", oldScroll);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});
const games: SkaterGameRow[] = [1, 2, 3].map((id) => ({player_id: id, player_name: `Invented ${id}`, date:"2026-10-10", goals:id, assists:1, points:id+1, shots:4, toi_per_game:1200}));
const yahoo: YahooSkaterRow[] = [
  {player_id:"1", percent_ownership:37, average_draft_pick:25, percent_drafted:0.9},
  {player_id:"2", percent_ownership:null, average_draft_pick:null, percent_drafted:null},
  {player_id:"3", percent_ownership:100, average_draft_pick:145, percent_drafted:0.9}
];
const weeks: SkaterWeek[] = [{key:"invented:1", startDate:"2026-10-05", endDate:"2026-10-11", weekNumber:1}];
describe("CW12624 fixed skater palette tokens", () => {
  it("uses semantic palette selections rather than inline hues in both table views and valuation modes", () => {
    render(<SkaterLeaderboard seasonId={20262027} gameRows={games} yahooRows={yahoo} matchupWeeks={weeks}/>);
    const row = (id:number) => within(screen.getByRole("table")).getByRole("row", {name: new RegExp(`Invented ${id}`)});
    function check(tokens:string[]) {
      [1,2,3].forEach((id) => {
        expect(row(id).getAttribute("data-bucket-palette")).toBe(tokens[id-1]);
        expect(row(id).style.getPropertyValue("--bucket-hue")).toBe("");
      });
    }
    check(["ownership-30","unknown","ownership-90"]);
    fireEvent.click(screen.getByRole("tab", {name:"Metrics"}));
    check(["ownership-30","unknown","ownership-90"]);
    fireEvent.click(screen.getByRole("button", {name:"Relative to ADP"}));
    check(["adp-3","no-pick","adp-1"]);
    fireEvent.click(screen.getByRole("tab", {name:"Value Overview"}));
    check(["adp-3","no-pick","adp-1"]);
  });
});
