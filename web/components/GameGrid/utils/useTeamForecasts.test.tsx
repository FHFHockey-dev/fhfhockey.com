import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import useTeamForecasts from "./useTeamForecasts";

const total = (value: number | null, status = "total") => ({ value, status, counted: 18, expected: 18, missing: 0, duplicates: 0 });
const categories = Object.fromEntries(["G", "A", "SOG", "PPP", "HIT", "BLK", "PIM"].map(key => [key, total(key === "G" ? 0 : 1.5)]));
const teamGame = { gameId: 103, date: "2026-10-07", startsAt: "2026-10-07T23:00:00Z", teamId: 1, team: "NJD", opponent: "NYI",
  edition: { date: "2026-10-07", issuedAt: "2026-10-07T14:00:00.000Z", state: "current" }, ruledOut: [], categories };
const reply = { status: "ok", generatedAt: "2026-10-07T16:00:00.000Z", games: [teamGame] };
const response = (value: unknown, ok = true) => ({ ok, json: async () => value });
const fetchMock = vi.fn();

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"], shouldAdvanceTime: true });
  vi.setSystemTime("2026-10-07T16:00:00Z"); vi.stubGlobal("fetch", fetchMock); fetchMock.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Game Grid team totals reader", () => {
  it("reads the one shared address once, with nothing added to it, and keeps a forecast zero", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result, rerender } = renderHook(() => useTeamForecasts(true));
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/forge/team-categories");
    expect(result.current.games[0].categories.G).toMatchObject({ value: 0, status: "total" });
    expect(result.current).not.toHaveProperty("newsChecked");
    rerender();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits for the schedule, then reads once however often it is switched", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result, rerender } = renderHook(({ enabled }) => useTeamForecasts(enabled), { initialProps: { enabled: false } });
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ enabled: false });
    rerender({ enabled: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never reads again by itself", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => { vi.advanceTimersByTime(12 * 3_600_000); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("updates the age on an open page without asking for data", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => { vi.advanceTimersByTime(2 * 3_600_000 + 1000); });
    expect(Date.parse(result.current.checkedAt) - Date.parse(reply.generatedAt)).toBeGreaterThanOrEqual(2 * 3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("moves its check time on at puck drop so a started game can leave", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => { vi.advanceTimersByTime(7 * 3_600_000 + 1000); });
    expect(Date.parse(result.current.checkedAt)).toBeGreaterThanOrEqual(Date.parse(teamGame.startsAt));
  });

  it("keeps the reply's own read time, and looks again an hour after it without reading", async () => {
    fetchMock.mockResolvedValue(response(reply));
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => { vi.advanceTimersByTime(3_600_000 + 1000); });
    expect(result.current.readAt).toBe(reply.generatedAt);
    expect(Date.parse(result.current.checkedAt) - Date.parse(reply.generatedAt)).toBeGreaterThanOrEqual(3_600_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the address says unavailable", response({ ...reply, status: "unavailable", games: [] })],
    ["a later report in place of a FORGE exclusion", response({ ...reply,
      games: [{ ...teamGame, ruledOut: [{ name: "Late Example", when: "since_forecast" }] }] })],
    ["an error status", response({}, false)],
    ["a reply that is not this one", response({ data: [] })],
  ])("reads unavailable when %s", async (_label, value) => {
    fetchMock.mockResolvedValue(value);
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
    expect(result.current.games).toEqual([]);
  });

  it("hides old numbers on retry, and a slow earlier answer cannot replace a later one", async () => {
    fetchMock.mockResolvedValueOnce(response(reply));
    const { result } = renderHook(() => useTeamForecasts(true));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let late!: (value: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
    act(() => result.current.retry());
    expect(result.current.status).toBe("loading");
    expect(result.current.games).toEqual([]);
    fetchMock.mockResolvedValueOnce(response({ ...reply, games: [] }));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => { late(response(reply)); });
    expect(result.current.games).toEqual([]);
  });

  it("gives up on a hung request and lets the visitor retry", async () => {
    fetchMock.mockImplementation((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) =>
      init.signal.addEventListener("abort", () => reject(new Error("aborted")))));
    const { result } = renderHook(() => useTeamForecasts(true));
    await act(async () => { vi.advanceTimersByTime(20_001); });
    await waitFor(() => expect(result.current.status).toBe("unavailable"));
  });
});
