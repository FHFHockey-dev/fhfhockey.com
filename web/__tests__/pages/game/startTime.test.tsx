import React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: { gameId: "2026020167" } }) }));
vi.mock("lib/cors-fetch", () => ({ default: fetchMock }));
vi.mock("components/PoissonDistributionChart", () => ({ default: () => null }));
vi.mock("components/GamePreview/GamePreview", () => ({ default: () => null }));

import GamePage from "pages/game/[gameId]";

// The NHL's own landing answer (Oct 23, 2026), saved unchanged; it carries the start as startTimeUTC.
const real = () => JSON.parse(readFileSync(path.join(process.cwd(), "../tasks/artifacts/player-cards-2026-10-26/history-qualification-01/LANDING-RAW.json"), "utf8"));
const NEW_YORK = "America/New_York", LOS_ANGELES = "America/Los_Angeles", UTC = "UTC", AUCKLAND = "Pacific/Auckland", home = process.env.TZ;
let landing: any, boxscore: any;
beforeEach(() => {
  landing = real(); const { id, season, gameDate, gameState, homeTeam, awayTeam } = real(); boxscore = { id, season, gameDate, gameState, homeTeam, awayTeam };
  fetchMock.mockReset().mockImplementation(async (url: string) => ({ ok: true, status: 200, json: async () => url.endsWith("/boxscore") ? boxscore : url.endsWith("/landing") ? landing : { data: [{}] } }));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Real network requests are forbidden")));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { cleanup(); if (home === undefined) delete process.env.TZ; else process.env.TZ = home; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const open = async (zone: string) => { process.env.TZ = zone; render(<GamePage />); await screen.findAllByText("Avalanche"); await act(async () => {}); return (document.body.textContent ?? "").replace(/\s/g, " "); };
const at = (startTimeUTC?: string) => { delete landing.startTimeUTC; if (startTimeUTC) landing.startTimeUTC = startTimeUTC; };

describe("the day and time of a game", () => {
  it.each([["OFF"], ["LIVE"], ["FUT"]])("uses the real start for a game that is %s, in the visitor's own zone", async (gameState) => {
    landing.gameState = boxscore.gameState = gameState; const start = new Date(real().startTimeUTC);
    for (const zone of [NEW_YORK, LOS_ANGELES, UTC, AUCKLAND]) {
      const text = await open(zone); cleanup();
      expect(text).toContain(new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short", timeZone: zone }).format(start).replace(/\s/g, " "));
      // The start is 1:00 AM UTC on Oct 24, so the day differs with the visitor, but it is never the day before the game.
      expect(text).toContain(zone === UTC || zone === AUCKLAND ? "Saturday, October 24, 2026" : "Friday, October 23, 2026"); expect(text).not.toContain("October 22");
    }
  });

  it.each([[NEW_YORK, "Friday, October 23, 2026 at 10:30 PM"], [LOS_ANGELES, "Friday, October 23, 2026 at 7:30 PM"], [UTC, "Saturday, October 24, 2026 at 2:30 AM"], [AUCKLAND, "Saturday, October 24, 2026 at 3:30 PM"]])("shows a late game at its real moment in %s", async (zone, words) => {
    at("2026-10-24T02:30:00Z"); expect(await open(zone)).toContain(words);
  });

  it.each([NEW_YORK, LOS_ANGELES, UTC, AUCKLAND, "Asia/Tokyo"])("shows only the day when there is only a date, the same one in %s", async (zone) => {
    at(); const text = await open(zone); expect(text).toContain("Friday, October 23, 2026"); expect(text).not.toMatch(/2026 at |\d:\d\d [AP]M/);
  });

  it("takes the start from the boxscore if only that has it", async () => {
    at(); boxscore.startTimeUTC = "2026-10-24T02:30:00Z"; expect(await open(NEW_YORK)).toContain("October 23, 2026 at 10:30 PM");
  });

  it("shows only the day while the NHL hasn't set the time", async () => {
    landing.gameState = "FUT"; landing.gameScheduleState = "TBD"; const text = await open(NEW_YORK); expect(text).toContain("Friday, October 23, 2026"); expect(text).not.toContain("2026 at ");
  });

  it.each(["soon", {}, 7])("falls back to the day for a start that can't be read: %j", async (start) => {
    landing.startTimeUTC = start; const text = await open(LOS_ANGELES); expect(text).toContain("Friday, October 23, 2026"); expect(text).not.toMatch(/2026 at |Invalid/);
  });

  it("says nothing without any date", async () => {
    at(); delete landing.gameDate; delete boxscore.gameDate; expect(await open(NEW_YORK)).not.toMatch(/2026 at|October|Invalid|1970/);
  });
});

it("gives a star's points and his number a line of their own", async () => {
  await open(NEW_YORK); const points = screen.getByText("1G, 3A, 4P"), role = screen.getByText("29 | C");
  expect([points.tagName, role.tagName]).toEqual(["DIV", "DIV"]); expect(points.nextElementSibling).toBe(role);
});
