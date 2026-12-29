// All three NHL answers must name the game asked for. Made-up skaters, no network.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ShiftChart from "../../pages/shiftChart";
import { loadGame } from "./data";
import { normalizeGame, UnavailableGameError } from "./model";
import { gameFixture } from "./testFixtures";

vi.mock("next/router", () => ({ useRouter: () => ({ isReady: true }) }));
vi.mock("next-usequerystate", () => ({
  queryTypes: { integer: {}, stringEnum: () => ({ withDefault: () => ({ fallback: "line-combination" }) }) },
  useQueryState: (key: string, parser: { fallback?: string }) => {
    const [value, set] = useState<unknown>(parser.fallback ?? null);
    // Stable, as the real setter is: the page's effects depend on it.
    const update = useCallback(async (next: unknown) => set(next), []);
    return [value, update];
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OTHER = "Unable to load this game: the NHL answered with a different game.";
type Part = "box" | "shifts" | "pbp";
const reply = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
function answers(asked: number, wrong: Part[], state = "FINAL", unverified?: { part: Part; id?: unknown }) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const target = decodeURIComponent(url);
    if (target.includes("/schedule/")) {
      return reply({ gameWeek: [{ date: "2026-10-10",
        games: [{ id: asked, gameState: "FINAL", homeTeam: { abbrev: "UTA" }, awayTeam: { abbrev: "COL" } }] }] });
    }
    const part: Part = target.includes("boxscore") ? "box" : target.includes("shiftcharts") ? "shifts" : "pbp";
    const id = Number(/\d{6,}/.exec(target)![0]);
    const f = gameFixture(id === asked && wrong.includes(part) ? 2026020042 : id);
    if (wrong.includes("box")) f.box.gameState = state;
    if (part === unverified?.part) {
      if (part !== "shifts") return reply({ ...f[part], id: unverified.id });
      return reply({ data: f.shifts.data.map((row, i) => i === 3 ? { ...row, gameId: unverified.id } : row) });
    }
    return reply(f[part]);
  }));
}
const failure = async (id: number) => loadGame(id).then(() => null, (error: unknown) => error as Error);

describe("game number", () => {
  it.each<[string, Part[]]>([
    ["box score", ["box"]],
    ["play list", ["pbp"]],
    ["shift chart", ["shifts"]],
    ["all three answers", ["box", "shifts", "pbp"]],
  ])("shows nothing when the %s is another game's", async (_name, wrong) => {
    answers(2026020043, wrong);
    expect((await failure(2026020043))?.message).toBe(OTHER);
  });
  it("refuses an unfinished other game without taking its date", async () => {
    answers(2026020043, ["box"], "LIVE");
    const error = await failure(2026020043);
    expect(error?.message).toBe(OTHER);
    expect(error).not.toBeInstanceOf(UnavailableGameError);
  });
  it.each([2026020042, undefined])("refuses one shift row numbered %s among the right ones", (gameId) => {
    const f = gameFixture();
    f.shifts.data[3] = { ...f.shifts.data[3], gameId: gameId as number };
    expect(() => normalizeGame(f.box, f.shifts, f.pbp)).toThrow(OTHER);
  });
  it("refuses a play list without a game number", () => {
    const f = gameFixture();
    expect(() => normalizeGame(f.box, f.shifts, { plays: f.pbp.plays })).toThrow(OTHER);
  });
  it.each<[Part, unknown]>([
    ["box", undefined],
    ["shifts", undefined],
    ["pbp", null],
    ["pbp", "2026020043"],
    ["pbp", 0],
    ["pbp", 1.5],
  ])("refuses an unverified %s number %s without claiming a different game", async (part, id) => {
    answers(2026020043, [], "FINAL", { part, id });
    const error = await failure(2026020043);
    expect(error?.message).toBe("Unable to load this game: we couldn't verify the game ID.");
    expect(error).not.toBeInstanceOf(UnavailableGameError);
  });
  it("keeps the selection without a chart when the play list has no ID, then retries with fresh answers", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    answers(2026020043, [], "FINAL", { part: "pbp" });
    render(<ShiftChart />);
    fireEvent.change(screen.getByLabelText("Select date"), { target: { value: "2026-10-10" } });
    await screen.findByRole("option", { name: "UTA vs COL" });
    fireEvent.change(screen.getByLabelText("Select game"), { target: { value: "2026020043" } });
    expect((await screen.findByRole("alert")).textContent).toContain("we couldn't verify the game ID.");
    expect(screen.queryByText(OTHER)).toBeNull();
    expect(screen.queryByRole("region", { name: "Scrollable shift chart" })).toBeNull();
    expect((screen.getByLabelText("Select date") as HTMLInputElement).value).toBe("2026-10-10");
    expect((screen.getByLabelText("Select game") as HTMLSelectElement).value).toBe("2026020043");

    answers(2026020043, []);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("region", { name: "Scrollable shift chart" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Select game") as HTMLSelectElement).value).toBe("2026020043");
  });
  it("keeps two right games loading at once", async () => {
    answers(2026020043, []);
    const games = await Promise.all([loadGame(2026020043), loadGame(2026020044)]);
    expect(games.map((game) => game.id)).toEqual([2026020043, 2026020044]);
  });
  it("keeps the visitor's chosen date and game, with Retry, when another game comes back", async () => {
    answers(2026020043, ["box"]);
    render(<ShiftChart />);
    fireEvent.change(screen.getByLabelText("Select date"), { target: { value: "2026-10-10" } });
    await screen.findByRole("option", { name: "UTA vs COL" });
    fireEvent.change(screen.getByLabelText("Select game"), { target: { value: "2026020043" } });
    expect(await screen.findByText(OTHER)).toBeTruthy();
    expect((screen.getByLabelText("Select date") as HTMLInputElement).value).toBe("2026-10-10");
    expect((screen.getByLabelText("Select game") as HTMLSelectElement).value).toBe("2026020043");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
