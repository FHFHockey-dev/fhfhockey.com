import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import useGridDay from "./useGridDay";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

it.each([
  ["a normal night", "2026-11-19T04:59:00Z", 181, "2026-11-18", "2026-11-19"],
  // 11:59 p.m. to 3:00 a.m. is four hours when the clocks go back and two when they go forward.
  ["the clocks going back", "2026-11-01T03:59:00Z", 241, "2026-10-31", "2026-11-01"],
  ["the clocks going forward", "2027-03-14T04:59:00Z", 121, "2027-03-13", "2027-03-14"],
])("moves on by itself at 3:00 a.m. New York time: %s", (_label, from, minutes, before, after) => {
  vi.setSystemTime(new Date(from));
  const { result } = renderHook(() => useGridDay());
  expect(result.current).toBe(before);
  advance(minutes * 60_000 - 1);
  expect(result.current).toBe(before);
  advance(1);
  expect(result.current).toBe(after);
  advance(25 * 3_600_000);
  expect(result.current).toBe(new Date(Date.parse(`${after}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10));
});
it("catches up when a sleeping tab comes back, and stops its timer when the grid closes", () => {
  vi.setSystemTime(new Date("2026-11-19T04:59:00Z"));
  const { result, unmount } = renderHook(() => useGridDay());
  vi.setSystemTime(new Date("2026-11-20T20:00:00Z"));
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(result.current).toBe("2026-11-20");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});
it("catches up within a minute of waking with the tab still in front, and redraws only when the day changes", () => {
  vi.setSystemTime(new Date("2026-11-19T04:59:00Z"));
  let renders = 0;
  const { result } = renderHook(() => { renders += 1; return useGridDay(); });
  advance(60 * 60_000);
  expect([result.current, renders]).toEqual(["2026-11-18", 1]);
  vi.setSystemTime(new Date("2026-11-19T08:20:00Z")); // The clock moved on; the timer did not.
  advance(60_000);
  expect([result.current, renders]).toEqual(["2026-11-19", 2]);
});
