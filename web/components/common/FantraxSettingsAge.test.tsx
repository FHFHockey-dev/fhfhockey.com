import { savedLocalTime } from "../../__tests__/helpers/fantraxSettingsLocalTime";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import FantraxSettingsAge, { formatFantraxSettingsAge } from "./FantraxSettingsAge";

const now = Date.parse("2026-12-31T12:00:00Z");

afterEach(() => { cleanup(); vi.useRealTimers(); });

it("uses visitor-local time, including offset equivalence, and marks out of date at 24 hours", () => {
  expect(formatFantraxSettingsAge("2026-12-30T12:00:00.000Z", now - 1))
    .toBe(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 23 hours old`);
  const atDay = `Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`;
  expect(formatFantraxSettingsAge("2026-12-30T12:00:00.000Z", now)).toBe(atDay);
  expect(formatFantraxSettingsAge("2026-12-30T07:00:00-05:00", now)).toBe(atDay);
  expect(formatFantraxSettingsAge("2026-12-30T18:00:00+06:00", now + 3600_000))
    .toBe(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`);
  expect(formatFantraxSettingsAge("2026-12-31T12:00:00.000000+00:00", now))
    .toBe(`Settings saved ${savedLocalTime("2026-12-31T12:00:00Z")} · less than an hour old`);
});

it.each([null, undefined, "", "?", "2026-12-30", "2026-12-30T12:00:00",
  "2026-02-30T12:00:00Z", "2026-12-31T12:00:01Z"])("does not invent freshness from an unknown time (%s)", (value) => {
  expect(formatFantraxSettingsAge(value, now)).toBe("Settings saved: time unknown");
});

it("updates as elapsed time crosses the threshold without another data request", () => {
  vi.useFakeTimers({ now: new Date("2026-12-31T11:59:00Z") });
  const { unmount } = render(<FantraxSettingsAge importedAt="2026-12-30T12:00:00Z" />);
  expect(screen.getByText(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 23 hours old`)).toBeTruthy();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(screen.getByText(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`)).toBeTruthy();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("uses whole hours or whole days and visitor-local daylight-saving time", () => {
  expect(formatFantraxSettingsAge("2026-12-31T07:00:00Z", now))
    .toBe(`Settings saved ${savedLocalTime("2026-12-31T07:00:00Z")} · 5 hours old`);
  expect(formatFantraxSettingsAge("2026-12-17T12:17:00Z", now + 3600_000))
    .toBe(`Settings saved ${savedLocalTime("2026-12-17T12:17:00Z")} · 14 days old · Out of date`);
  expect(formatFantraxSettingsAge("2026-07-01T12:00:00Z", Date.parse("2026-07-01T13:00:00Z")))
    .toBe(`Settings saved ${savedLocalTime("2026-07-01T12:00:00Z")} · 1 hour old`);
  // 23 actual hours across the spring clock change are not a stale day.
  expect(formatFantraxSettingsAge("2026-03-07T15:00:00Z", Date.parse("2026-03-08T14:00:00Z")))
    .toBe(`Settings saved ${savedLocalTime("2026-03-07T15:00:00Z")} · 23 hours old`);
});

it("never renders a server-zone or clock-dependent label before hydration", async () => {
  vi.useFakeTimers({ now: new Date(now) });
  const fixture = <FantraxSettingsAge importedAt="2026-12-30T12:00:00Z" />;
  const markup = renderToString(fixture);
  expect(markup).not.toContain("Settings saved");
  expect(markup).not.toContain("UTC");
  expect(markup).not.toContain("Out of date");
  const container = document.createElement("div");
  container.innerHTML = markup;
  document.body.appendChild(container);
  const onRecoverableError = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => { root = hydrateRoot(container, fixture, { onRecoverableError }); });
  expect(container.textContent).toBe(`Settings saved ${savedLocalTime("2026-12-30T12:00:00Z")} · 1 day old · Out of date`);
  expect(onRecoverableError).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  container.remove();
});
