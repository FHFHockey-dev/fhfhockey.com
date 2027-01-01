import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ from: vi.fn(), post: vi.fn(), snack: vi.fn() }));

vi.mock("next/head", () => ({ default: () => null }));
vi.mock("next/router", () => ({ useRouter: () => ({ query: {}, push: vi.fn(), replace: vi.fn(), isReady: true }) }));
vi.mock("contexts/AuthProviderContext", () => {
  const auth = { isLoading: false, isRoleLoading: false, user: { id: "u1", role: "admin" } };
  return { useAuth: () => auth, useUser: () => auth.user };
});
vi.mock("lib/supabase", () => ({
  default: { from: mocks.from, auth: { getSession: vi.fn() } },
  doPOST: mocks.post,
  createClientWithToken: vi.fn()
}));
vi.mock("hooks/useCurrentSeason", () => ({ default: () => ({ seasonId: 20252026 }) }));
vi.mock("components/Admin/CronRouteRunner", () => ({ default: () => null }));
vi.mock("notistack", () => ({ useSnackbar: () => ({ enqueueSnackbar: mocks.snack, closeSnackbar: vi.fn() }) }));

import DbIndexPage from "pages/db";

// Rule 19 fixtures at 2026-04-03T03:30Z (contract nhl-game-state-v1), date descending.
const STARTED_GAMES = [
  // A 10 pm ET start dated Apr 2: started, still being played.
  { id: 2025021002, date: "2026-04-02", startTime: "2026-04-03T02:00:00.000Z", game_state: "LIVE",
    game_schedule_state: "OK", game_state_observed_at: "2026-04-03T03:20:00.000Z" },
  { id: 2025021001, date: "2026-04-01", startTime: "2026-04-01T23:00:00.000Z", game_state: "FINAL",
    game_schedule_state: "OK", game_state_observed_at: "2026-04-02T02:00:00.000Z" },
  // Postponed: never final.
  { id: 2025021003, date: "2026-04-01", startTime: "2026-04-01T23:00:00.000Z", game_state: "FUT",
    game_schedule_state: "PPD", game_state_observed_at: "2026-04-01T18:00:00.000Z" },
  // Unknown state: the labelled start + 8 h fallback decides.
  { id: 2025021004, date: "2026-03-31", startTime: "2026-03-31T23:00:00.000Z", game_state: null,
    game_schedule_state: null, game_state_observed_at: null }
];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("/db finished games (rule 19, contract nhl-game-state-v1)", () => {
  it("lists games the stored state calls final, not every started game", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-04-03T03:30:00.000Z"));
    mocks.from.mockImplementation((table: string) => {
      let head = false;
      const chain: any = {
        select: (_columns: string, options?: { head?: boolean }) => {
          head = options?.head === true;
          return chain;
        },
        eq: () => chain,
        lte: () => chain,
        order: () => chain,
        returns: () => chain,
        then: (resolve: (value: unknown) => unknown) =>
          resolve(head || table !== "games"
            ? { count: 0, data: null, error: null }
            : { data: STARTED_GAMES, error: null })
      };
      return chain;
    });

    render(<DbIndexPage />);

    expect(await screen.findByText(/Update stats for 2 games between 2026-04-01 ~ 2026-03-31/)).toBeTruthy();
  });
});


describe("NST team repair controls", () => {
  const setup = () => {
    mocks.post.mockReset();
    mocks.snack.mockClear();
    mocks.from.mockImplementation(() => {
      const chain: any = { select: () => chain, eq: () => chain, lte: () => chain,
        order: () => chain, returns: () => chain, then: (resolve: any) => resolve({ count: 0, data: [], error: null }) };
      return chain;
    });
    return render(<DbIndexPage />);
  };
  const tables = ["nst_team_all", "nst_team_5v5", "nst_team_pp", "nst_team_pk"];
  const select = (table: string) => fireEvent.click(screen.getByRole("checkbox", { name: table }));
  const range = () => {
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-03-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-03-08" } });
  };
  const run = () => fireEvent.click(screen.getByRole("button", { name: "Fill selected tables once" }));
  it("does not revive a legacy saved cursor or choose any table; nightly remains explicit", async () => {
    localStorage.setItem("nst-team-stats-backfill", JSON.stringify({ mode: "forward", startDate: "2026-03-01", cursor: "2026-03-02", requestsRun: 7 }));
    try {
      setup();
      for (const table of tables) expect((screen.getByRole("checkbox", { name: table }) as HTMLInputElement).checked).toBe(false);
      expect(screen.getByText("FORGE reads this table")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Resume Pending" })).toBeNull();
      expect(mocks.post).not.toHaveBeenCalled();
      expect((screen.getByRole("button", { name: "Fill selected tables once" }) as HTMLButtonElement).disabled).toBe(true);
      mocks.post.mockResolvedValue({ success: true, message: "nightly complete" });
      fireEvent.click(screen.getByRole("button", { name: "Run nightly equivalent" }));
      await waitFor(() => expect(mocks.post).toHaveBeenCalledExactlyOnceWith("/api/Teams/nst-team-stats?date=all"));
    } finally { localStorage.removeItem("nst-team-stats-backfill"); }
  });
  it("selects ALL alone and sends its exact manually chosen date range once", async () => {
    setup(); select("nst_team_5v5"); select("nst_team_all"); range();
    expect((screen.getByRole("checkbox", { name: "nst_team_5v5" }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("checkbox", { name: "nst_team_5v5" }) as HTMLInputElement).disabled).toBe(true);
    mocks.post.mockResolvedValue({ success: true, complete: true, message: "Finished", remainingDatesCount: 0, remainingPairsCount: 0 });
    run();
    await waitFor(() => expect(mocks.post).toHaveBeenCalledExactlyOnceWith("/api/Teams/nst-team-stats?tables=nst_team_all&from=2026-03-01&to=2026-03-08"));
  });
  it("reports partial work without cursor replays; only another explicit click submits the original scope", async () => {
    setup(); select("nst_team_5v5"); select("nst_team_pp"); range();
    const response = { success: true, complete: false, message: "Some pages remain", processedDates: ["2026-03-08"], remainingDates: ["2026-03-07"], remainingDatesCount: 3, remainingPairsCount: 5, nextStartDate: "2026-03-07" };
    mocks.post.mockResolvedValue(response);
    run();
    expect(await screen.findByText(/3 dates.*5 table-date pairs/)).toBeTruthy();
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith("/api/Teams/nst-team-stats?tables=nst_team_5v5%2Cnst_team_pp&from=2026-03-01&to=2026-03-08");
    run(); await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(2));
    expect(mocks.post.mock.calls[1]).toEqual(mocks.post.mock.calls[0]);
  });
});
