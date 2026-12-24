import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: { gameId: "2026020167" } }) }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("components/PoissonDistributionChart", () => ({ default: () => null }));

import GamePage from "pages/game/[gameId]";

// The NHL's own landing answer for a finished game (Oct 23, 2026), saved unchanged. Its shape is the point of these tests.
const real = () => JSON.parse(readFileSync(path.join(process.cwd(), "../tasks/artifacts/player-cards-2026-10-26/history-qualification-01/LANDING-RAW.json"), "utf8"));
let landing: any, boxscore: any;
const ok = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });

beforeEach(() => {
  landing = real();
  const { id, season, gameDate, gameState, venue, homeTeam, awayTeam } = real();
  boxscore = { id, season, gameDate, gameState, venue, homeTeam, awayTeam };
  fetchMock.mockReset().mockImplementation(async (url: string) => ok(url.endsWith("/boxscore") ? boxscore : url.endsWith("/landing") ? landing : { data: [{}] }));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Real network requests are forbidden")));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { cleanup(); expect(globalThis.fetch).not.toHaveBeenCalled(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const open = async () => { render(<GamePage />); await screen.findByText("Three Stars of the Game"); await act(async () => {}); return document.body.textContent ?? ""; };
const star = (more = {}) => ({ ...real().summary.threeStars[0], ...more });

describe("a finished game", () => {
  it("shows the NHL's real answer, names included", async () => {
    const text = await open();
    for (const words of ["N. MacKinnon", "M. Necas", "A. Lehkonen", "1G, 3A, 4P", "29 | C", "Avalanche"]) expect(text).toContain(words);
    expect(screen.getByAltText("N. MacKinnon's headshot").getAttribute("src")).toContain("8477492.png");
    expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it("still takes a name sent as plain text", async () => {
    landing.summary.threeStars = [star({ name: "Plain Name" })];
    expect(await open()).toContain("Plain Name"); expect(screen.getByAltText("Plain Name's headshot")).toBeTruthy();
  });

  it.each([["no name", undefined], ["null", null], ["an empty object", {}], ["another language only", { cs: "Jméno" }], ["a number", 7]])("shows a star without a name for %s", async (_what, name) => {
    landing.summary.threeStars = [star({ name })];
    const text = await open(); expect(text).toContain("1G, 3A, 4P"); expect(text).not.toMatch(/undefined|null|\[object/); expect(screen.queryByAltText(/headshot/)).toBeNull(); expect(document.querySelector('img[src*="8477492"]')!.getAttribute("alt")).toBe("");
  });

  it.each([undefined, null, "", {}, 7])("shows a star without a headshot: %j", async (headshot) => {
    landing.summary.threeStars = [star({ headshot })];
    expect(await open()).toContain("N. MacKinnon"); expect(screen.queryByAltText(/headshot/)).toBeNull();
  });

  it("shows a goalie star with name, number and position, and no numbers of his game", async () => {
    landing.summary.threeStars = [{ star: 1, playerId: 9900001, teamAbbrev: "COL", headshot: null, name: { default: "M. Goalie" }, sweaterNo: 98, position: "G", savePctg: 0.777, goalsAgainstAverage: 5.55 },
      { star: 2, name: { default: "S. Goalie" }, sweaterNo: 97, position: "G", goals: 0, assists: 8, points: 8 }];
    const text = await open(); expect(text).toContain("M. Goalie"); expect(text).toContain("98 | G"); expect(text).toContain("97 | G"); expect(text).not.toMatch(/undefined|777|5\.55|0G|8A|8P|\dG,/);
  });

  it("leaves out what a skater star lacks instead of printing undefined", async () => {
    landing.summary.threeStars = [star({ goals: undefined }), star({ name: { default: "No Number" }, sweaterNo: undefined }), null];
    const text = await open(); expect(text).not.toMatch(/undefined|null/); expect(text).toContain("No Number");
  });

  it("survives teams without a name or logo", async () => {
    boxscore.homeTeam = { abbrev: "COL" }; boxscore.awayTeam = { ...boxscore.awayTeam, commonName: null, logo: {} };
    const text = await open(); expect(text).toContain("COL"); expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it("survives scratches without a full name", async () => {
    const list = [{ id: 1, firstName: { default: "Ann" }, lastName: { default: "Whole" } }, { id: 2, lastName: { default: "Half" } }, { id: 3, firstName: "Plain", lastName: "Text" }, { id: 4 }, null];
    landing.summary.gameInfo = { homeTeam: { scratches: list }, awayTeam: { scratches: null } };
    const text = await open(); for (const name of ["Ann Whole", "Half", "Plain Text"]) expect(text).toContain(name); expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it.each<[string, () => void, string?]>([
    ["a team record", () => { landing.homeTeam.record = { default: "7-2-1" }; landing.awayTeam.record = {}; }, "7-2-1"],
    ["the game's status", () => { landing.summary.gameStatus = { detailedState: { default: "Final/OT" }, seriesStatusShort: {} }; }, "Final/OT"],
    ["a venue", () => { landing.gameSchedule = { venue: { default: {} } }; landing.summary.gameInfo = { venue: { name: { default: "Made-up Hall" } } }; }, "Made-up Hall"],
    ["broadcasts", () => { landing.gameSchedule = { tvBroadcasts: { network: "TV-1" } }; }],
    ["a broadcast entry", () => { landing.gameSchedule = { tvBroadcasts: [null, { network: "TV-2" }] }; }, "TV-2"],
    ["shots and abbreviations", () => { boxscore.homeTeam.sog = {}; boxscore.homeTeam.abbrev = { default: "COL" }; landing.summary.teamGameStats = [{ category: "hits", homeValue: {}, awayValue: 9 }]; }, "COL"],
    ["a team name", () => { boxscore.homeTeam.commonName = { default: {} }; boxscore.awayTeam.commonName = "Plain Team"; }, "Plain Team"],
  ])("survives %s in another shape", async (_what, change, words) => {
    change(); const text = await open(); if (words) expect(text).toContain(words); expect(text).not.toMatch(/undefined|null|\[object/);
  });

  it("survives lists that aren't lists, and no summary at all", async () => {
    landing.summary = { threeStars: {}, teamGameStats: {}, gameInfo: { homeTeam: { scratches: {} } } }; await open(); cleanup();
    landing.summary = null; expect(await open()).toContain("SOG");
  });

  // Player numbers are made up; the NHL's answer has no team totals for them.
  const players = (hits: unknown, blockedShots: unknown) => ({ forwards: [{ hits, blockedShots, pim: 2 }, { hits: 3, blockedShots: 1, pim: 0 }], defense: [{ hits: 1, blockedShots: 4, pim: 4 }], goalies: [{ hits: 50, blockedShots: 50, pim: 50 }] });
  const table = () => [...document.querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent).join(" "));
  const official = (category: string, homeValue: unknown, awayValue: unknown) => ({ category, homeValue, awayValue });

  it("adds hits and blocks up from the players the page already loads, and hides rows nobody can fill", async () => {
    boxscore.playerByGameStats = { homeTeam: players(6, 2), awayTeam: players(0, 0) };
    const text = await open(); expect(table()).toEqual(["24 SOG 34", "10 HIT 4", "7 BLK 5"]); expect(text).not.toContain("N/A");
    expect(fetchMock.mock.calls.filter(([url]) => !url.includes("/stats/rest/")).length).toBe(2);
  });

  it("prefers the NHL's own team numbers and shows every row they fill", async () => {
    boxscore.playerByGameStats = { homeTeam: players(6, 2), awayTeam: players(0, 0) };
    landing.summary.teamGameStats = [official("hits", 21, 25), official("blockedShots", 14, 11), official("pim", 6, 0), official("faceoffWinningPctg", 0.5375, 0.4625), official("powerPlay", "1/4", "0/3"), official("powerPlayPctg", 0.25, 0)];
    await open(); expect(table()).toEqual(["24 SOG 34", "21 HIT 25", "14 BLK 11", "6 PIM 0", "53.75% FO% 46.25%", "25.00% PPG 0.00%"]);
  });

  it("shows a dash, never a lower sum or 0, for the one team with a missing player number", async () => {
    boxscore.playerByGameStats = { homeTeam: players(undefined, 2), awayTeam: players(0, 0) }; await open();
    expect(table()).toEqual(["24 SOG 34", "— HIT 4", "7 BLK 5"]);
  });

  it.each<[string, any]>([["an empty player entry", { forwards: [null], defense: [{ hits: 1, blockedShots: 1 }] }], ["groups that aren't lists", { forwards: {}, defense: "x" }], ["no players", {}]])("survives %s", async (_what, homeTeam) => {
    boxscore.playerByGameStats = { homeTeam, awayTeam: players(0, 0) }; await open(); expect(table()).toEqual(["24 SOG 34", "— HIT 4", "— BLK 5"]);
  });

  it("doesn't add up penalty minutes, because players' numbers lack bench penalties", async () => {
    boxscore.playerByGameStats = { homeTeam: players(6, 2), awayTeam: players(0, 0) }; await open(); expect(table().join()).not.toContain("PIM");
  });

  it("hides the scratches box with its heading when nobody is listed, and a team without any", async () => {
    expect(await open()).not.toContain("Scratches"); cleanup();
    landing.summary.gameInfo = { homeTeam: { scratches: [] }, awayTeam: { scratches: [{ id: 1, firstName: { default: "Ann" }, lastName: { default: "Whole" } }] } }; await open();
    const box = screen.getByText("Scratches").parentElement!.parentElement!; expect(box.textContent).toContain("Lightning"); expect(box.textContent).toContain("Ann Whole"); expect(box.textContent).not.toContain("Avalanche");
  });
});
