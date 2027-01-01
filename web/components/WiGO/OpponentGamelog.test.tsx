import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import styles from "./OpponentGameLog.module.scss";
import OpponentGamelog, { getScheduleRefetchInterval } from "./OpponentGamelog";

const { fetchSchedule } = vi.hoisted(() => ({ fetchSchedule: vi.fn() }));
vi.mock("lib/cors-fetch", () => ({ default: fetchSchedule }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const game = (id: number, extra: Record<string, unknown> = {}) => ({
  id, season: 20252026, gameType: 2, gameDate: `2026-01-0${id}`,
  startTimeUTC: `2026-01-0${id}T23:00:00Z`, gameState: "FUT", gameScheduleState: "OK",
  homeTeam: { id: 1, abbrev: "NJD", score: 3 }, awayTeam: { id: 2, abbrev: "NYI", score: 2 }, ...extra
});
function mount(games: ReturnType<typeof game>[]) {
  fetchSchedule.mockResolvedValue({ ok: true, json: async () => ({ games }) });
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <OpponentGamelog teamId={1} seasonId={20252026} />
  </QueryClientProvider>);
}
describe("opponent team schedule", () => {
  beforeEach(() => fetchSchedule.mockReset());
  it("orders and deduplicates games, excluding unrelated teams and seasons", async () => {
    const { container } = mount([game(3), game(1, { gameState: "OFF" }), game(3), game(2),
      game(4, { season: 20242025 }), game(5, { homeTeam: { id: 3 }, awayTeam: { id: 4 } })]);
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(4);
    const rows = container.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("W 3-2");
    expect(rows[1].getAttribute("aria-current")).toBe("true");
  });
  it("never highlights a completed final game as upcoming", async () => {
    const { container } = mount([game(1, { gameState: "FINAL", gameOutcome: { lastPeriodType: "OT" } })]);
    await screen.findByText("W 3-2 (OT)");
    expect(container.querySelector("[aria-current]")).toBeNull();
  });
  it("skips postponed games when choosing the next game", async () => {
    const { container } = mount([game(1, { gameScheduleState: "PPD" }), game(2)]);
    await screen.findByText("Postponed");
    expect(container.querySelector("tbody tr")?.getAttribute("aria-current")).toBeNull();
    expect(container.querySelectorAll("tbody tr")[1].getAttribute("aria-current")).toBe("true");
  });
  it("shows away perspective, shootout result and live scores", async () => {
    mount([game(1, { homeTeam: { id: 2, abbrev: "NYI", score: 3 }, awayTeam: { id: 1, abbrev: "NJD", score: 2 }, gameState: "OFF", gameOutcome: { lastPeriodType: "SO" } }), game(2, { gameState: "LIVE" })]);
    await screen.findByText("L 2-3 (SO)");
    expect(screen.getByText("@ NYI")).toBeTruthy();
    expect(screen.getByText("Live 3-2")).toBeTruthy();
  });
  it("uses the same local timezone for date and start time across UTC midnight", async () => {
    const options = Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone: "America/Los_Angeles" });
    mount([game(1, { startTimeUTC: "2026-01-02T03:00:00Z" })]);
    await screen.findByText("7:00 PM");
    expect(screen.getByText("Thu, Jan 1")).toBeTruthy();
  });
  it("does not crash on an invalid start time", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mount([game(1, { startTimeUTC: "invalid" })]);
    await screen.findByText("Time TBD");
    expect(screen.getByText("Date TBD")).toBeTruthy();
  });
  it("titles the list as the team's schedule on screen", async () => {
    mount([game(1)]);
    expect((await screen.findByRole("table")).querySelector("caption")?.textContent).toContain("NJD team schedule");
  });
  it("renders the team schedule participation caveat as ordinary visible caption text", async () => {
    mount([game(1)]);
    const caveat = await screen.findByText(/player participation is not guaranteed/i);
    expect(caveat.closest("caption")).not.toBeNull();
    expect(caveat.classList.contains(styles.visuallyHidden)).toBe(false);
    expect(caveat.closest("[aria-hidden=true]")).toBeNull();
  });
  it("shows an explicit empty state", async () => {
    mount([]);
    await screen.findByText("No schedule data available for this team and season.");
  });

  it("shares team/season requests and refetches when team context changes", async () => {
    fetchSchedule.mockResolvedValue({ ok: true, json: async () => ({ games: [game(1)] }) });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (teamId: number) => <QueryClientProvider client={client}>
      <OpponentGamelog teamId={teamId} seasonId={20252026} />
      <OpponentGamelog teamId={teamId} seasonId={20252026} />
    </QueryClientProvider>;
    const { rerender } = render(view(1));
    await screen.findAllByRole("table");
    expect(fetchSchedule).toHaveBeenCalledTimes(1);
    rerender(view(2));
    await screen.findAllByRole("table");
    expect(fetchSchedule).toHaveBeenCalledTimes(2);
    expect(fetchSchedule).toHaveBeenLastCalledWith(expect.stringContaining("/NYI/20252026"));
  });

  it("shows exactly five recent and five upcoming rows around the next game", async () => {
    const games = Array.from({ length: 13 }, (_, i) => {
      const date = "2026-01-" + String(i + 1).padStart(2, "0");
      return game(i + 1, { gameDate: date, startTimeUTC: date + "T23:00:00Z",
        gameState: i < 6 ? "OFF" : "FUT", awayTeam: { id: 2, abbrev: "F" + (i + 1), score: 2 } });
    });
    const { container } = mount(games);
    await screen.findByRole("table");
    const rows = [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    expect(rows).toHaveLength(10);
    expect(rows.map(row => row.cells[1].textContent)).toEqual(
      ["vs. F2","vs. F3","vs. F4","vs. F5","vs. F6","vs. F7","vs. F8","vs. F9","vs. F10","vs. F11"]);
    expect(rows.filter(row => row.getAttribute("aria-current") === "true")).toEqual([rows[5]]);
    expect(screen.getByText(/player participation is not guaranteed/i).closest("caption")).not.toBeNull();
  });

  it("keeps the recent window through the final game without highlighting a future game", async () => {
    const games = Array.from({ length: 12 }, (_, i) => {
      const date = "2026-01-" + String(i + 1).padStart(2, "0");
      return game(i + 1, { gameDate: date, startTimeUTC: date + "T23:00:00Z", gameState: "FINAL",
        awayTeam: { id: 2, abbrev: "F" + (i + 1), score: 2 } });
    });
    const { container } = mount(games);
    await screen.findByRole("table");
    const rows = [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    expect(rows).toHaveLength(6);
    expect(rows.map(row => row.cells[1].textContent)).toEqual(["vs. F7","vs. F8","vs. F9","vs. F10","vs. F11","vs. F12"]);
    expect(container.querySelector("[aria-current]")).toBeNull();
  });

  it("does not show the previous team's rows while the new team schedule is loading after a trade", async () => {
    let resolveTrade!: (value: {ok: boolean; json: () => Promise<{games: ReturnType<typeof game>[]}>}) => void;
    const fresh = new Promise<{ok:boolean; json:()=>Promise<{games:ReturnType<typeof game>[]}>}>(resolve => { resolveTrade = resolve; });
    fetchSchedule.mockResolvedValueOnce({ ok: true, json: async () => ({ games: [game(1)] }) }).mockReturnValueOnce(fresh);
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const view = (teamId:number) => <QueryClientProvider client={client}><OpponentGamelog teamId={teamId} seasonId={20252026} /></QueryClientProvider>;
    const { rerender } = render(view(1));
    await screen.findByText("vs. NYI");
    rerender(view(2));
    expect(screen.getByText("Loading schedule...")).toBeTruthy();
    expect(screen.queryByText("vs. NYI")).toBeNull();
    resolveTrade({ok:true,json:async()=>({games:[game(2,{homeTeam:{id:3,abbrev:"ZQX"},awayTeam:{id:2,abbrev:"NYI"}})]})});
    await screen.findByText("@ ZQX");
    expect(fetchSchedule).toHaveBeenCalledTimes(2);
    expect(fetchSchedule).toHaveBeenLastCalledWith(expect.stringContaining("/NYI/20252026"));
    expect(screen.queryByText("vs. NYI")).toBeNull();
  });

  it("surfaces a failed schedule request", async () => {
    fetchSchedule.mockResolvedValue({ ok: false, status: 503 });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <OpponentGamelog teamId={1} seasonId={20252026} />
    </QueryClientProvider>);
    await screen.findByText("Failed to load game log.");
  });

  it("says the player has no current team instead of asking for a player", () => {
    render(<QueryClientProvider client={new QueryClient()}>
      <OpponentGamelog teamId={null} seasonId={20262027} hasPlayer />
    </QueryClientProvider>);
    expect(screen.getByText("No current team, so no team schedule.")).toBeTruthy();
    expect(screen.queryByText("Select a player")).toBeNull();
  });
});

describe("schedule polling", () => {
  const now = Date.parse("2026-11-03T18:00:00Z");
  const at = (iso: string, extra: Record<string, unknown> = {}) => ({ ...game(1), startTimeUTC: iso, ...extra }) as any;

  it("polls every 30 s while a game is live", () => {
    expect(getScheduleRefetchInterval([at("2026-11-03T17:00:00Z", { gameState: "LIVE" })], now)).toBe(30_000);
  });

  it("polls every 5 min on a game day", () => {
    expect(getScheduleRefetchInterval([at("2026-11-04T00:00:00Z")], now)).toBe(300_000);
  });

  it("does not poll with no game near, after a final, or for a postponed game", () => {
    expect(getScheduleRefetchInterval([at("2026-11-06T00:00:00Z")], now)).toBe(false);
    expect(getScheduleRefetchInterval([at("2026-11-03T15:00:00Z", { gameState: "OFF" })], now)).toBe(false);
    expect(getScheduleRefetchInterval([at("2026-11-04T00:00:00Z", { gameScheduleState: "PPD" })], now)).toBe(false);
    expect(getScheduleRefetchInterval([], now)).toBe(false);
  });
});

describe("next opponent schedule evidence", () => {
  it("keeps suspended, TBD and untimed games visible but never highlights them as a known next game", async () => {
    const suspended=game(1,{gameState:"LIVE",gameScheduleState:"SUSP",awayTeam:{id:2,abbrev:"SUS"}});
    const tbd=game(2,{gameScheduleState:"TBD",awayTeam:{id:2,abbrev:"TBD"}});
    const untimed=game(3,{startTimeUTC:"2026-01-03",awayTeam:{id:2,abbrev:"UNT"}});
    const valid=game(4,{awayTeam:{id:2,abbrev:"YES"}});
    const {container}=mount([valid,tbd,untimed,suspended]);
    await screen.findByText("vs. YES");
    expect(screen.getByText("Suspended")).toBeTruthy();
    expect(screen.getAllByText("Time TBD")).toHaveLength(2);
    expect(container.querySelector("[aria-current=true]")?.textContent).toContain("vs. YES");
    expect(container.querySelectorAll("[aria-current=true]")).toHaveLength(1);
  });

  it("does not nominate a next game when all remaining start evidence is unavailable", async () => {
    const {container}=mount([game(1,{gameScheduleState:"TBD"}),game(2,{startTimeUTC:"invalid"}),game(3,{gameScheduleState:"SUSP"})]);
    await screen.findByRole("table");
    expect(container.querySelector("[aria-current=true]")).toBeNull();
    expect(screen.getByText("Suspended")).toBeTruthy();
  });
});
