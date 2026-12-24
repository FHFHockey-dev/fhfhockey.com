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

  it("survives lists that aren't lists, and no summary at all", async () => {
    landing.summary = { threeStars: {}, teamGameStats: {}, gameInfo: { homeTeam: { scratches: {} } } }; await open(); cleanup();
    landing.summary = null; expect(await open()).toContain("N/A");
  });
});
