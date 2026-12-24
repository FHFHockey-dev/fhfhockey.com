import React from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: { gameId: "2026029902" } }) }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("next/image", () => ({ default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} /> }));
vi.mock("components/PoissonDistributionChart", () => ({ default: () => null }));
vi.mock("components/GamePreview/GamePreview", () => ({ default: () => <div data-testid="game-preview" /> }));

import GamePage from "pages/game/[gameId]";

// Invented game. The goalie carries numbers the live view must never show.
const team = (abbrev: string, name: string, score: number, sog: number) => ({ abbrev, commonName: { default: name }, logo: "/x.svg", score, sog });
const roster = (hits: number) => ({ forwards: [{ hits, blockedShots: 1 }], defense: [{ hits: 1, blockedShots: 6 }], goalies: [{ name: { default: "Made-up Goalie" }, savePctg: 0.777, starter: true }] });
const box = (more = {}) => ({ id: 2026029902, season: 20262027, gameDate: "2026-11-14", gameState: "LIVE", periodDescriptor: { number: 2, periodType: "REG" }, clock: { timeRemaining: "07:42", inIntermission: false },
  homeTeam: team("VGK", "Golden Knights", 3, 31), awayTeam: team("CBJ", "Blue Jackets", 2, 28), playerByGameStats: { homeTeam: roster(11), awayTeam: roster(14) }, ...more });
let boxscore: any, landing: any;
const ok = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });

beforeEach(() => {
  boxscore = box(); landing = { gameState: "LIVE" };
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 14, 21, 14) });
  fetchMock.mockReset().mockImplementation(async (url: string) => ok(url.endsWith("/boxscore") ? boxscore : url.endsWith("/landing") ? landing : { data: [{}] }));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Real network requests are forbidden")));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { cleanup(); expect(globalThis.fetch).not.toHaveBeenCalled(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const open = async () => { render(<GamePage />); await screen.findAllByText("Golden Knights"); await act(async () => {}); };
const live = () => within(screen.getByRole("region", { name: "Team comparison" }));
/** What a screen reader gets from a row, and what is only drawn. */
const heard = (row: HTMLElement) => [...row.children].filter((part) => part.getAttribute("aria-hidden") !== "true").map((part) => part.textContent).join("");
const seen = (row: HTMLElement) => [...row.children].filter((part) => part.getAttribute("aria-hidden") === "true").map((part) => part.textContent).join("");
const text = () => document.body.textContent ?? "";

describe("a game in progress", () => {
  it.each(["LIVE", "CRIT"])("shows the team comparison for %s instead of an apology", async (gameState) => {
    landing = { gameState }; boxscore = box({ gameState });
    await open();
    expect(text()).not.toContain("Game details are not available.");
    expect(screen.getAllByText("In Progress").length).toBeGreaterThan(0);
    expect(live().getByText("In progress · 2nd Period · 07:42 left")).toBeTruthy();
    expect(live().getAllByRole("listitem").map(heard)).toEqual([
      "Shots on goal: Golden Knights 31, Blue Jackets 28", "Hits: Golden Knights 12, Blue Jackets 15", "Blocked shots: Golden Knights 7, Blue Jackets 7"]);
    expect(live().getAllByRole("listitem").map(seen)).toEqual(["31Shots on goal28", "12Hits15", "7Blocked shots7"]);
  });

  it("marks each number with its own team's colour, home left and away right", async () => {
    await open(); const [row] = live().getAllByRole("listitem"), marks = [...row.querySelectorAll("i")];
    expect(marks.map((mark) => mark.style.getPropertyValue("--team"))).toEqual(["var(--home-primary-color)", "var(--away-primary-color)"]);
    expect([marks[0].nextSibling?.textContent, marks[1].previousSibling?.textContent]).toEqual(["31", "28"]);
  });

  it("reads a missing number as not known, and shows a dash", async () => {
    boxscore = box({ homeTeam: { ...box().homeTeam, sog: undefined }, playerByGameStats: undefined }); await open();
    const [row] = live().getAllByRole("listitem");
    expect(heard(row)).toBe("Shots on goal: Golden Knights not known, Blue Jackets 28"); expect(seen(row)).toBe("—Shots on goal28");
  });

  it("lets the period line break only between its parts", async () => {
    await open();
    expect(live().getByText(/^In progress/).textContent!.split(" ")).toEqual(["In\u00a0progress\u00a0·", "2nd\u00a0Period\u00a0·", "07:42\u00a0left"]);
  });

  it("puts the loading time before the numbers", async () => {
    await open(); const note = live().getByText(/^Loaded at/), [row] = live().getAllByRole("listitem");
    expect(note.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says when its numbers were loaded and that it doesn't update by itself", async () => {
    await open();
    expect(live().getByText(/^Loaded at 9:14\sPM\. This page doesn't update by itself\. Reload it for newer numbers\.$/)).toBeTruthy();
  });

  it("asks for nothing the page didn't ask for before", async () => {
    await open();
    expect(fetchMock.mock.calls.map(([url]) => url.replace(/\?.*/, "")).sort()).toEqual([
      "https://api-web.nhle.com/v1/gamecenter/2026029902/boxscore", "https://api-web.nhle.com/v1/gamecenter/2026029902/landing",
      ...Array(2).fill("https://api.nhle.com/stats/rest/en/team/powerplay"), ...Array(2).fill("https://api.nhle.com/stats/rest/en/team/summary")]);
  });

  it("says in plain words when there is nothing to compare yet", async () => {
    boxscore = box({ homeTeam: { ...box().homeTeam, sog: undefined }, awayTeam: { ...box().awayTeam, sog: undefined }, playerByGameStats: undefined });
    await open();
    expect(live().getByText("Live details aren't shown here yet.")).toBeTruthy();
    expect(live().queryAllByRole("listitem")).toEqual([]);
  });

  it("shows no goalie", async () => {
    await open();
    expect(text()).not.toMatch(/Made-up Goalie|777|goalie|chance/i);
  });

  it("calls the game over when it ended between the two answers", async () => {
    boxscore = box({ gameState: "OFF" });
    await open();
    expect(live().getByText("Final")).toBeTruthy();
    expect(text()).not.toMatch(/in progress/i);
    expect(live().getByText("The game just ended. Reload the page for the summary.")).toBeTruthy();
  });
});

describe("moments around a live game", () => {
  it("dates its numbers by the older answer", async () => {
    let arrive!: (value: unknown) => void;
    fetchMock.mockImplementation((url: string) => url.endsWith("/landing") ? new Promise((resolve) => { arrive = resolve; }) : Promise.resolve(ok(url.endsWith("/boxscore") ? boxscore : { data: [{}] })));
    await open(); expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull();
    vi.setSystemTime(new Date(2026, 10, 14, 21, 25)); await act(async () => arrive(ok(landing)));
    expect(live().getByText(/^Loaded at 9:14/)).toBeTruthy();
  });

  it("shows the finished view after a reload once the game is over", async () => {
    await open(); expect(live()).toBeTruthy(); cleanup();
    landing = { gameState: "OFF" }; boxscore = box({ gameState: "OFF" }); await open();
    expect(text()).toContain("Three Stars of the Game"); expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull();
  });
});

describe("every other game stays as it was", () => {
  it.each([["FUT", /Scheduled/], ["PRE", /Scheduled/], ["OFF", /Three Stars of the Game/], ["FINAL", /Three Stars of the Game/], ["OVER", /Three Stars of the Game/]] as const)("%s has no live block", async (gameState, own) => {
    landing = { gameState }; boxscore = box({ gameState });
    await open();
    expect(text()).toMatch(own); expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull(); expect(text()).not.toContain("Loaded at");
  });
  it.each(["SUSP", "PPD", "CNCL"])("a game stopped as %s has no live block, whichever answer says so", async (gameScheduleState) => {
    for (const [b, l] of [[{ gameScheduleState }, {}], [{}, { gameScheduleState }]]) {
      boxscore = box(b); landing = { gameState: "LIVE", ...l }; await open();
      expect(text()).toContain("Game details are not available."); expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull(); cleanup();
    }
  });
  it("an unknown state keeps the old sentence", async () => {
    landing = { gameState: "ODD" }; await open();
    expect(text()).toContain("Game details are not available."); expect(screen.queryByRole("region", { name: "Team comparison" })).toBeNull();
  });
});
